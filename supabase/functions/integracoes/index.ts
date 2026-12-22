// Função "integracoes": liga os apps de delivery (iFood, 99Food, Keeta, aiqfome) ao painel.
//  - aiqfome_autorizar (painel, só o dono): troca o código do login ID Magalu pelo token da loja
//  - sincronizar  (agendador, a cada 30 s): busca eventos novos, cria/atualiza pedidos e confirma o recebimento
//  - status       (gatilho do banco): mudança de status no painel → avisa o app
//  - verificar_codigo (link do entregador): confere o código de entrega no app e finaliza
//  - testar       (painel, só o dono): testa as chaves
//  - webhook      (Open Delivery: ?plataforma=keeta|99food): o app empurra o evento na hora
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-app-signature, x-app-id, x-app-merchantid",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

function chaveServico(): string {
  const antiga = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (antiga) return antiga;
  const novas = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (novas) { try { const o = JSON.parse(novas); return o.default ?? Object.values(o)[0] as string; } catch { return novas; } }
  throw new Error("Chave de serviço do Supabase não encontrada");
}
const db = createClient(Deno.env.get("SUPABASE_URL")!, chaveServico(), { auth: { persistSession: false } });
const IFOOD_URL = (Deno.env.get("IFOOD_API_URL") ?? "https://merchant-api.ifood.com.br").replace(/\/$/, "");
const MAGALU_TOKEN = "https://id.magalu.com/oauth/token";
const AIQ_REDIRECT = Deno.env.get("AIQFOME_REDIRECT") ?? "https://marmitariacentral.com.br/aiqfome.html";

type Cfg = { plataforma: string; ativo: boolean; client_id: string; client_secret: string; merchant_id: string | null; base_url: string | null;
  confirmar_auto: boolean; token: string | null; token_expira: string | null; refresh_token?: string | null };
type Evento = { id: string; codigo: string; pedidoId: string; bruto: unknown };

class ErroApp extends Error { constructor(msg: string, public status = 0) { super(msg); } }

// toda chamada tem tempo limite: um app pendurado não segura os outros
const pedir = (url: string, opc: RequestInit = {}, ms = 15000) => fetch(url, { ...opc, signal: AbortSignal.timeout(ms) });
// quando cada login foi renovado por esta instância (não joga fora um login recém-feito por causa de um 401 passageiro)
const loginEm = new Map<string, number>();

// mesmo aviso no máximo uma vez a cada 10 minutos (não enche o histórico)
async function logLimitado(plataforma: string, acao: string, detalhe: string) {
  const { data: ult } = await db.from("integracao_log").select("em").eq("plataforma", plataforma).eq("acao", acao).order("id", { ascending: false }).limit(1).maybeSingle();
  if (ult && Date.now() - new Date(ult.em).getTime() < 10 * 60000) return;
  await log(plataforma, acao, false, detalhe);
}
async function log(plataforma: string, acao: string, ok: boolean, detalhe = "", pedido_id: string | null = null) {
  await db.from("integracao_log").insert({ plataforma, acao, ok, detalhe: String(detalhe).slice(0, 1000), pedido_id });
}

async function hmacHex(chave: string, texto: string) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(chave), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(texto));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ---------------------------------------------------------------- HTTP com os apps
// Chama a API do app. Se o login venceu (401) faz login de novo e repete uma vez;
// se o app estiver instável (429/5xx/rede) espera um pouco e repete até 2 vezes.
async function chamar(cfg: Cfg, metodo: string, caminho: string, corpo?: unknown, extra: Record<string, string> = {}) {
  for (let tentativa = 1; ; tentativa++) {
    try { return await chamarUmaVez(cfg, metodo, caminho, corpo, extra); }
    catch (e) {
      const st = e instanceof ErroApp ? e.status : 0;
      const relogar = st === 401 && tentativa === 1 && !/oauth|token/.test(caminho);
      const instavel = (st === 0 && !(e instanceof ErroApp)) || st === 429 || st === 502 || st === 503 || st === 504;
      if (relogar) { if (cfg.token) await new Promise((r) => setTimeout(r, 1500)); continue; } // o token foi apagado em chamarUmaVez: obterToken faz login de novo
      if (instavel && tentativa <= 2 && !caminho.includes("events:polling")) { await new Promise((r) => setTimeout(r, tentativa * 2500)); continue; }
      throw e;
    }
  }
}
async function chamarUmaVez(cfg: Cfg, metodo: string, caminho: string, corpo?: unknown, extra: Record<string, string> = {}) {
  const od = cfg.plataforma !== "ifood";
  const base = od ? String(cfg.base_url || "").replace(/\/$/, "") : IFOOD_URL;
  if (!base) throw new ErroApp("Endereço da API do app não configurado.");
  const token = await obterToken(cfg);
  const texto = corpo === undefined ? "" : JSON.stringify(corpo);
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: "application/json", ...extra };
  if (corpo !== undefined) headers["Content-Type"] = "application/json";
  if (od && cfg.plataforma === "keeta") headers["X-App-Signature"] = await hmacHex(cfg.client_secret, texto);
  if (!od && cfg.merchant_id && caminho.includes("events:polling")) headers["x-polling-merchants"] = cfg.merchant_id;
  const r = await pedir(base + caminho, { method: metodo, headers, body: corpo === undefined ? undefined : texto });
  if (r.status === 401 && Date.now() - (loginEm.get(cfg.plataforma) ?? 0) > 5 * 60000) {
    // só apaga se ninguém renovou nesse meio tempo
    await db.from("integracoes").update({ token: null, token_expira: null }).eq("plataforma", cfg.plataforma).eq("token", token);
    cfg.token = null; cfg.token_expira = null;
  }
  const t = await r.text();
  let dados: any = null; try { dados = t ? JSON.parse(t.replace(/("[^"\\]*"\s*:\s*)(-?\d{16,})(?=\s*[,}\]])/g, '$1"$2"')) : null; } catch { dados = t; }
  if (!r.ok) throw new ErroApp(`${metodo} ${caminho} → ${r.status} ${typeof dados === "string" ? dados.slice(0, 200) : JSON.stringify(dados)?.slice(0, 200)}`, r.status);
  return { status: r.status, dados };
}

async function obterToken(cfg: Cfg): Promise<string> {
  if (cfg.token && cfg.token_expira && new Date(cfg.token_expira).getTime() > Date.now() + 60000) return cfg.token;
  if (!cfg.client_id || !cfg.client_secret) throw new ErroApp("Chaves do app (client id / secret) não configuradas.");
  // outra chamada pode ter acabado de renovar: aproveita o login que já está no banco
  const { data: atual } = await db.from("integracoes").select("token,token_expira,refresh_token").eq("plataforma", cfg.plataforma).maybeSingle();
  if (atual?.refresh_token) cfg.refresh_token = atual.refresh_token;
  if (atual?.token && atual.token !== cfg.token && atual.token_expira && new Date(atual.token_expira).getTime() > Date.now() + 60000) {
    cfg.token = atual.token; cfg.token_expira = atual.token_expira; return atual.token;
  }
  let r: Response;
  if (cfg.plataforma === "aiqfome") return tokenMagalu(cfg, { grant_type: "refresh_token", refresh_token: cfg.refresh_token ?? "" });
  if (cfg.plataforma === "ifood") {
    r = await pedir(`${IFOOD_URL}/authentication/v1.0/oauth/token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grantType: "client_credentials", clientId: cfg.client_id, clientSecret: cfg.client_secret }) });
  } else {
    const base = String(cfg.base_url || "").replace(/\/$/, "");
    if (!base) throw new ErroApp("Endereço da API do app não configurado.");
    r = await pedir(`${base}/oauth/token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "client_credentials", client_id: cfg.client_id, client_secret: cfg.client_secret, ...(cfg.plataforma === "keeta" ? { scope: "od.all" } : {}) }) });
  }
  const j = await r.json().catch(() => ({}));
  const token = j.accessToken ?? j.access_token;
  if (!r.ok || !token) throw new ErroApp(`Login no app recusado (${r.status}). Confira o client id e o client secret.`, r.status);
  const exp = new Date(Date.now() + (Number(j.expiresIn ?? j.expires_in) || 3600) * 1000).toISOString();
  cfg.token = token; cfg.token_expira = exp; loginEm.set(cfg.plataforma, Date.now());
  await db.from("integracoes").update({ token, token_expira: exp }).eq("plataforma", cfg.plataforma);
  return token;
}

// aiqfome: login pelo ID Magalu (código de autorização no começo, depois refresh token)
async function tokenMagalu(cfg: Cfg, campos: Record<string, string>): Promise<string> {
  if (campos.grant_type === "refresh_token" && !campos.refresh_token) throw new ErroApp("Loja ainda não autorizada no aiqfome. No painel, clique em \"Autorizar loja no aiqfome\".");
  const r = await pedir(MAGALU_TOKEN, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: cfg.client_id, client_secret: cfg.client_secret, redirect_uri: AIQ_REDIRECT, ...campos }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) {
    if (campos.grant_type === "refresh_token") {
      // duas renovações ao mesmo tempo: a outra ganhou e já gravou um login bom — usa o dela
      await new Promise((ok) => setTimeout(ok, 1500));
      const { data: a } = await db.from("integracoes").select("token,token_expira,refresh_token").eq("plataforma", "aiqfome").maybeSingle();
      if (a?.refresh_token && a.refresh_token !== campos.refresh_token && a.token && new Date(a.token_expira ?? 0).getTime() > Date.now()) {
        cfg.token = a.token; cfg.token_expira = a.token_expira; cfg.refresh_token = a.refresh_token; return a.token;
      }
      // ID Magalu fora do ar não pode apagar a autorização da loja: só apaga quando ele diz que ela não vale mais
      if (![400, 401].includes(r.status) || !/invalid_grant|invalid_token|expired|revoked/i.test(`${j.error ?? ""} ${j.error_description ?? ""}`))
        throw new ErroApp(`ID Magalu instável (${r.status} ${j.error ?? ""}). Tento de novo sozinho.`, 503);
      await db.from("integracoes").update({ refresh_token: null, token: null, token_expira: null }).eq("plataforma", "aiqfome").eq("refresh_token", campos.refresh_token);
    }
    throw new ErroApp(`ID Magalu recusou o login (${r.status} ${j.error_description ?? j.error ?? ""}). Autorize a loja de novo no painel.`, r.status);
  }
  const exp = new Date(Date.now() + (Number(j.expires_in) || 7200) * 1000).toISOString();
  loginEm.set("aiqfome", Date.now());
  cfg.token = j.access_token; cfg.token_expira = exp; cfg.refresh_token = j.refresh_token ?? cfg.refresh_token;
  await db.from("integracoes").update({ token: cfg.token, token_expira: exp, refresh_token: cfg.refresh_token }).eq("plataforma", "aiqfome");
  return cfg.token!;
}

// ---------------------------------------------------------------- conversão do pedido do app → pedido do painel
const num = (v: any) => { if (v == null) return 0; if (typeof v === "object") return Number(v.value ?? v.amount ?? 0) || 0; return Number(v) || 0; };
const texto = (v: any, max = 300) => String(v ?? "").trim().slice(0, max);

function formaPagamento(metodos: any[], prepago: boolean) {
  if (prepago) return { pagamento: "pago_app", pagamento_status: "pago", troco_para: null as number | null };
  const m = (metodos || []).find((x: any) => !/ONLINE|PREPAID/i.test(String(x.type ?? ""))) ?? metodos?.[0] ?? {};
  const met = String(m.method ?? m.methodType ?? "").toUpperCase();
  const troco = num(m.cash?.changeFor ?? m.changeFor) || null;
  if (met.includes("CASH") || met.includes("DINHEIRO")) return { pagamento: "dinheiro", pagamento_status: "na_entrega", troco_para: troco };
  if (met.includes("PIX")) return { pagamento: "pix_entrega", pagamento_status: "na_entrega", troco_para: null };
  return { pagamento: "cartao_entrega", pagamento_status: "na_entrega", troco_para: null };
}

function converterIfood(o: any) {
  const entrega = o.orderType === "DELIVERY";
  const end = o.delivery?.deliveryAddress ?? {};
  const pagos = o.payments ?? {};
  const prepago = num(pagos.pending) === 0 && num(pagos.prepaid) > 0;
  const itens = (o.items ?? []).map((it: any) => ({
    nome: texto(it.name, 120), quantidade: Number(it.quantity) || 1, preco_unitario: num(it.unitPrice), total: num(it.totalPrice ?? it.price),
    observacao: texto(it.observations, 200), adicionais: (it.options ?? []).map((op: any) => ({ grupo: texto(op.groupName, 60), nome: texto(op.name, 120), quantidade: Number(op.quantity) || 1, preco: num(op.price ?? op.unitPrice) })),
  }));
  const tot = o.total ?? {};
  const fone = String(o.customer?.phone?.number ?? "").replace(/\D/g, "");
  return {
    canal: "ifood", api_pedido_id: String(o.id), id_externo: texto(o.displayId, 40) || null,
    cliente_nome: texto(o.customer?.name, 80) || "Cliente iFood",
    cliente_telefone: fone.length >= 10 ? fone : null,
    tipo: entrega ? "entrega" : "retirada",
    endereco: entrega ? texto([end.formattedAddress ?? [end.streetName, end.streetNumber].filter(Boolean).join(", "), end.complement, end.reference ? `Ref.: ${end.reference}` : ""].filter(Boolean).join(" - ")) : null,
    bairro: entrega ? texto(end.neighborhood, 80) || null : null,
    entrega_lat: end.coordinates?.latitude ?? null, entrega_lng: end.coordinates?.longitude ?? null,
    entrega_pelo_app: entrega && o.delivery?.deliveredBy === "IFOOD",
    itens, subtotal: num(tot.subTotal), taxa_entrega: num(tot.deliveryFee), desconto: num(tot.benefits),
    total: num(tot.orderAmount), total_app: num(tot.orderAmount),
    ...formaPagamento(pagos.methods ?? [], prepago),
    observacao: [texto(o.extraInfo, 250), o.delivery?.pickupCode ? `Cód. coleta: ${o.delivery.pickupCode}` : "", fone && o.customer?.phone?.localizer ? `Localizador: ${o.customer.phone.localizer}` : ""].filter(Boolean).join(" · ") || null,
    agendado_para: o.orderTiming === "SCHEDULED" ? (o.schedule?.deliveryDateTimeStart ?? null) : null,
    status: "novo",
  };
}

function converterOD(o: any, plataforma: string) {
  const entrega = o.type === "DELIVERY";
  const end = o.delivery?.deliveryAddress ?? {};
  const pagos = o.payments ?? {};
  const prepago = num(pagos.pending) === 0 && num(pagos.prepaid) > 0;
  const itens = (o.items ?? []).map((it: any) => ({
    nome: texto(it.name, 120), quantidade: Number(it.quantity) || 1, preco_unitario: num(it.unitPrice), total: num(it.totalPrice),
    observacao: texto(it.specialInstructions, 200), adicionais: (it.options ?? []).map((op: any) => ({ grupo: "", nome: texto(op.name, 120), quantidade: Number(op.quantity) || 1, preco: num(op.unitPrice) })),
  }));
  const taxa = (o.otherFees ?? []).filter((f: any) => /DELIVERY/i.test(f.type ?? "")).reduce((s: number, f: any) => s + num(f.price), 0);
  const tot = o.total ?? {};
  const fone = String(o.customer?.phone?.number ?? "").replace(/\D/g, "");
  return {
    canal: plataforma, api_pedido_id: String(o.id), id_externo: texto(o.displayId, 40) || null,
    cliente_nome: texto(o.customer?.name, 80) || `Cliente ${plataforma}`,
    cliente_telefone: fone.length >= 10 ? fone : null,
    tipo: entrega ? "entrega" : "retirada",
    endereco: entrega ? texto([end.formattedAddress ?? [end.street, end.number].filter(Boolean).join(", "), end.complement, end.reference ? `Ref.: ${end.reference}` : ""].filter(Boolean).join(" - ")) : null,
    bairro: entrega ? texto(end.district, 80) || null : null,
    entrega_lat: end.coordinates?.latitude ?? null, entrega_lng: end.coordinates?.longitude ?? null,
    entrega_pelo_app: entrega && /MARKETPLACE|PARTNER|PLATFORM/i.test(o.delivery?.deliveredBy ?? ""),
    itens, subtotal: num(tot.itemsPrice), taxa_entrega: taxa, desconto: num(tot.discount),
    total: num(tot.orderAmount), total_app: num(tot.orderAmount),
    ...formaPagamento(pagos.methods ?? [], prepago),
    observacao: texto(o.extraInfo, 250) || null,
    agendado_para: o.orderTiming === "SCHEDULED" ? (o.schedule?.scheduledDateTimeStart ?? null) : null,
    status: "novo",
  };
}

// ---------------------------------------------------------------- eventos
async function buscarEventos(cfg: Cfg): Promise<Evento[]> {
  if (cfg.plataforma === "ifood") {
    const { status, dados } = await chamar(cfg, "GET", "/order/v1.0/events:polling");
    if (status === 204 || !Array.isArray(dados)) return [];
    return dados.map((e: any) => ({ id: e.id, codigo: e.code ?? e.fullCode, pedidoId: e.orderId, bruto: e }));
  }
  let caminho = "/v1/events:polling";
  if (cfg.plataforma === "99food") { // a 99Food exige o tipo de evento e a data inicial
    const tipos = ["CREATED", "CONFIRMED", "READY_FOR_PICKUP", "DISPATCHED", "DELIVERED", "CONCLUDED", "CANCELLED", "CANCELLATION_REQUESTED", "ORDER_CANCELLATION_REQUEST"];
    const q = new URLSearchParams(); tipos.forEach((t) => q.append("eventType", t));
    q.set("fromTime", new Date(Date.now() - 12 * 3600000).toISOString().replace(/\.\d{3}Z$/, "Z"));
    caminho += "?" + q.toString();
  }
  const { status, dados } = await chamar(cfg, "GET", caminho);
  const lista: any[] = status === 204 ? [] : Array.isArray(dados) ? dados : (dados?.events ?? []);
  if (cfg.plataforma === "aiqfome") {
    // a fila do aiqfome devolve no máximo 100 eventos e guarda os que não reconhecemos (ex.: CONCLUDED, que o app não deixa
    // reconhecer); por isso busca também só os de pedido novo, para um pedido novo nunca ficar atrás desses
    try {
      const r = await chamar(cfg, "GET", "/v1/events:polling?eventType=CREATED");
      const novos: any[] = r.status === 204 ? [] : Array.isArray(r.dados) ? r.dados : (r.dados?.events ?? []);
      const vistos = new Set(lista.map((e) => String(e.eventId ?? e.id)));
      for (const e of novos) if (!vistos.has(String(e.eventId ?? e.id))) lista.push(e);
    } catch (e) { await logLimitado("aiqfome", "busca de pedidos novos", (e as Error).message); }
  }
  return lista.map((e: any) => ({ id: e.eventId ?? e.id, codigo: e.eventType, pedidoId: e.orderId, bruto: e }));
}
async function confirmarEventos(cfg: Cfg, evs: Evento[]) {
  if (!evs.length) return;
  if (cfg.plataforma === "ifood") await chamar(cfg, "POST", "/order/v1.0/events/acknowledgment", evs.map((e) => ({ id: e.id })));
  else {
    let lista = evs;
    for (let tentativa = 0; tentativa < 3 && lista.length; tentativa++) {
      try { await chamar(cfg, "POST", "/v1/events/acknowledgment", lista.map((e) => ({ id: e.id, orderId: e.pedidoId, eventType: e.codigo }))); return; }
      catch (err) {
        // o app recusou alguns tipos de evento (ex.: 422 "The selected 6.eventType is invalid"): tira esses e reconhece o resto
        if (!(err instanceof ErroApp) || err.status !== 422) throw err;
        const ruins = new Set([...err.message.matchAll(/(\d+)\.eventType/g)].map((m) => Number(m[1])));
        if (!ruins.size) throw err;
        const tipos = [...new Set([...ruins].map((i) => lista[i]?.codigo).filter(Boolean))];
        const { data: ult } = await db.from("integracao_log").select("em").eq("plataforma", cfg.plataforma).eq("acao", "reconhecer eventos").order("id", { ascending: false }).limit(1).maybeSingle();
        if (!ult || Date.now() - new Date(ult.em).getTime() > 6 * 3600000) await log(cfg.plataforma, "reconhecer eventos", true, `O app não aceita reconhecer estes tipos: ${tipos.join(", ")} (ignorados, sem problema)`);
        lista = lista.filter((_, i) => !ruins.has(i));
      }
    }
  }
}

const NOVO = new Set(["PLC", "PLACED", "CREATED"]);
const CANCELOU = new Set(["CAN", "CANCELLED", "ORDER_CANCELLED"]);
const CONCLUIU = new Set(["CON", "CONCLUDED", "DELIVERED"]);
const CONFIRMOU = new Set(["CFM", "CONFIRMED"]);
const SAIU = new Set(["DSP", "DISPATCHED"]);
const PRONTO = new Set(["RTP", "READY_FOR_PICKUP"]);
const PEDIU_CODIGO = new Set(["DDCR", "DELIVERY_DROP_CODE_REQUESTED"]);
const ORDEM = ["novo", "preparo", "pronto", "saiu", "entregue"];

// tipos de aviso no formato próprio da 99Food (orderNew, orderConfirm, orderReady, orderCancel...) → código Open Delivery
function codigoNativo(tipo: string): string | null {
  const t = tipo.toLowerCase();
  if (!t) return null;
  if (/cancel/.test(t)) return /request|apply|ask/.test(t) && !/agree|success|done|confirm/.test(t) ? null : "CANCELLED";
  if (/new|creat|place/.test(t)) return "CREATED";
  if (/finish|complete|conclu|deliver(ed|y_?done)|arriv/.test(t)) return "CONCLUDED";
  if (/dispatch|deliver|ontheway|on_the_way|pickedup|picked_up|depart|sending/.test(t)) return "DISPATCHED";
  if (/ready|prepared|cooked/.test(t)) return "READY_FOR_PICKUP";
  if (/confirm|accept/.test(t)) return "CONFIRMED";
  return null;
}

async function pedidoDoApp(cfg: Cfg, apiId: string) {
  const { data } = await db.from("pedidos").select("*").eq("canal", cfg.plataforma).eq("api_pedido_id", apiId).maybeSingle();
  return data;
}
// muda o status vindo do app (sem mandar de volta)
async function statusDoApp(p: any, status: string, extra: Record<string, unknown> = {}) {
  if (!p || p.status === status || ["cancelado", "entregue"].includes(p.status) && status !== "cancelado") return;
  if (status !== "cancelado" && ORDEM.indexOf(status) <= ORDEM.indexOf(p.status)) return; // nunca volta para trás
  const { error } = await db.from("pedidos").update({ status, api_sincronizado: status, ...extra }).eq("id", p.id);
  if (error) throw new Error(error.message);
}

// historico: pedido antigo que não tinha entrado (recuperação) — entra já com o status final, na data original, sem aceitar no app
async function criarPedido(cfg: Cfg, apiId: string, historico?: { status: string }) {
  if (await pedidoDoApp(cfg, apiId)) return; // já existe
  const caminho = cfg.plataforma === "ifood" ? `/order/v1.0/orders/${apiId}` : `/v1/orders/${apiId}`;
  const { dados } = await chamar(cfg, "GET", caminho);
  const reg: Record<string, unknown> = cfg.plataforma === "ifood" ? converterIfood(dados) : converterOD(dados, cfg.plataforma);
  if (historico) {
    Object.assign(reg, { status: historico.status, api_sincronizado: historico.status });
    const quando = dados?.createdAt ?? dados?.created_at;
    if (quando && !isNaN(new Date(quando).getTime())) reg.criado_em = new Date(quando).toISOString();
  }
  const { data: novo, error } = await db.from("pedidos").insert(reg).select("*").single();
  if (error) {
    // duplicado: só é "tudo certo" se o pedido realmente já está gravado (senão avisa, nunca some em silêncio)
    if (error.code === "23505" && (await pedidoDoApp(cfg, String(reg.api_pedido_id ?? apiId)))) return;
    throw new Error("Não consegui gravar o pedido: " + error.message);
  }
  await log(cfg.plataforma, historico ? "pedido recuperado" : "pedido novo", true, `#${novo.numero} (${reg.id_externo ?? apiId})`, novo.id);
  if (historico) return;
  if (cfg.confirmar_auto) {
    try {
      await confirmarNoApp(cfg, novo);
      await db.from("pedidos").update({ status: "preparo", api_sincronizado: "preparo" }).eq("id", novo.id);
    } catch (e) { await log(cfg.plataforma, "confirmar", false, (e as Error).message, novo.id); }
  }
}

async function processar(cfg: Cfg, e: Evento) {
  const c = String(e.codigo || "").toUpperCase();
  if (NOVO.has(c)) return criarPedido(cfg, e.pedidoId);
  const p = await pedidoDoApp(cfg, e.pedidoId);
  if (!p) { if (CONFIRMOU.has(c)) return criarPedido(cfg, e.pedidoId); return; }
  if (CANCELOU.has(c)) { await statusDoApp(p, "cancelado", { motivo_cancelamento: `Cancelado no ${cfg.plataforma === "ifood" ? "iFood" : cfg.plataforma}` }); return log(cfg.plataforma, "cancelado no app", true, `#${p.numero}`, p.id); }
  if (CONCLUIU.has(c)) return statusDoApp(p, "entregue");
  if (CONFIRMOU.has(c)) return statusDoApp(p, "preparo");
  if (PRONTO.has(c)) return statusDoApp(p, "pronto");
  if (SAIU.has(c)) return statusDoApp(p, "saiu");
  if (PEDIU_CODIGO.has(c)) { await db.from("pedidos").update({ precisa_codigo_app: true }).eq("id", p.id); return; }
}

// aiqfome: quando a busca de pedidos é recusada, registra o que a API de lojas responde (ajuda a achar a causa)
async function diagnosticoAiq(cfg: Cfg) {
  const { data: ult } = await db.from("integracao_log").select("em").eq("plataforma", "aiqfome").eq("acao", "diagnóstico").order("id", { ascending: false }).limit(1).maybeSingle();
  if (ult && Date.now() - new Date(ult.em).getTime() < 10 * 60000) return;
  const token = await obterToken(cfg);
  const partes: string[] = [];
  for (const u of ["https://plataforma.aiqfome.com/api/v2/store", "https://plataforma.aiqfome.com/api/od/v1/merchant", "https://plataforma.aiqfome.com/api/v1/store"]) {
    try { const r = await pedir(u, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } }); partes.push(`${u.replace("https://plataforma.aiqfome.com", "")} → ${r.status} ${(await r.text()).slice(0, 220)}`); }
    catch (e) { partes.push(`${u} → ${(e as Error).message}`); }
  }
  await log("aiqfome", "diagnóstico", false, partes.join(" | "));
}

// aiqfome: cadastra o nosso sistema como "Software Service" da loja (onboarding do Open Delivery)
const AIQ = "https://plataforma.aiqfome.com";
async function onboardingAiq(cfg: Cfg, forcar = false) {
  if (!forcar) {
    const { data: ult } = await db.from("integracao_log").select("em").eq("plataforma", "aiqfome").eq("acao", "onboarding").order("id", { ascending: false }).limit(1).maybeSingle();
    if (ult && Date.now() - new Date(ult.em).getTime() < 10 * 60000) return;
  }
  const token = await obterToken(cfg);
  const h = { Authorization: `Bearer ${token}`, Accept: "application/json", "Content-Type": "application/json" };
  let lojaId = cfg.merchant_id;
  const rl = await pedir(`${AIQ}/api/v2/store`, { headers: h });
  const tl = await rl.text();
  try { const j = JSON.parse(tl); const lista = Array.isArray(j?.data) ? j.data : Array.isArray(j) ? j : j?.data ? [j.data] : []; if (lista[0]?.id) lojaId = String(lista[0].id); } catch { /* segue */ }
  if (!lojaId) { await log("aiqfome", "onboarding", false, `Não achei o ID da loja: GET /api/v2/store → ${rl.status} ${tl.slice(0, 250)}`); return; }
  const corpo = { merchantId: "marmitaria-central", orderingAppMerchantId: Number(lojaId),
    getMerchantURL: { baseURL: `${Deno.env.get("SUPABASE_URL")}/functions/v1/integracoes/aiqfome` } };
  const r = await pedir(`${AIQ}/api/od/v1/merchantOnboarding?merchantId=marmitaria-central`, { method: "PUT", headers: h, body: JSON.stringify(corpo) });
  const t = await r.text();
  await db.from("integracoes").update({ merchant_id: lojaId }).eq("plataforma", "aiqfome");
  cfg.merchant_id = lojaId;
  await log("aiqfome", "onboarding", r.ok, `loja ${lojaId} → ${r.status} ${t.slice(0, 300)}`);
}

// aiqfome: rede de segurança. A cada ~2 min confere na lista de pedidos da loja (API V2) se algum pedido de hoje
// não entrou no painel. Pedido recente (até 30 min, não pronto e não cancelado) entra normal; mais antigo só fica
// registrado como "pedido faltando", para a loja decidir (pode já ter sido lançado à mão).
let lojasAiq: { ids: string[]; em: number } | null = null;
async function aiqV2(cfg: Cfg, caminho: string) {
  const token = await obterToken(cfg);
  const r = await pedir(`${AIQ}/api/v2${caminho}`, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
  const t = await r.text();
  let j: any = null; try { j = t ? JSON.parse(t) : null; } catch { j = t; }
  if (!r.ok) throw new ErroApp(`GET /api/v2${caminho} → ${r.status} ${t.slice(0, 200)}`, r.status);
  return j;
}
async function lojasDoAiq(cfg: Cfg): Promise<{ id: string; nome: string }[]> {
  const j = await aiqV2(cfg, "/store");
  const lista = Array.isArray(j?.data) ? j.data : Array.isArray(j) ? j : j?.data ? [j.data] : [];
  return lista.filter((l: any) => l?.id).map((l: any) => ({ id: String(l.id), nome: String(l.name ?? l.store_name ?? l.nome ?? "") }));
}
const horaAiq = (s: string) => new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : s.replace(" ", "T") + "-03:00").getTime();
async function conferirPedidosAiq(cfg: Cfg) {
  if (!lojasAiq || Date.now() - lojasAiq.em > 6 * 3600000) {
    const ls = await lojasDoAiq(cfg);
    const ids = ls.map((l) => l.id);
    if (cfg.merchant_id && !ids.includes(cfg.merchant_id)) ids.push(cfg.merchant_id);
    lojasAiq = { ids, em: Date.now() };
  }
  const hojeBR = new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 10);
  const ontemBR = new Date(Date.now() - 27 * 3600000).toISOString().slice(0, 10);
  const achados: any[] = [];
  for (const loja of lojasAiq.ids.slice(0, 5)) {
    const j = await aiqV2(cfg, `/orders/search?filter[store_id]=${loja}&filter[date_start]=${ontemBR}&filter[date_end]=${hojeBR}`);
    for (const o of (Array.isArray(j?.data) ? j.data : [])) if (o?.order_id) achados.push(o);
  }
  if (!achados.length) return;
  const ids = [...new Set(achados.map((o) => String(o.order_id)))];
  const { data: ja } = await db.from("pedidos").select("api_pedido_id").eq("canal", "aiqfome").in("api_pedido_id", ids);
  const tem = new Set((ja ?? []).map((r) => r.api_pedido_id));
  for (const o of achados) {
    const id = String(o.order_id);
    if (tem.has(id)) continue;
    tem.add(id);
    if (o.is_cancelled) continue;
    const idade = Date.now() - horaAiq(String(o.created_at ?? ""));
    const recente = idade >= 0 && idade < 30 * 60000 && !o.is_ready && !o.is_delivered;
    if (recente) {
      try {
        await criarPedido(cfg, id);
        await log("aiqfome", "conferência", true, `${id}: pedido não veio na busca normal e foi lançado pela conferência`);
      } catch (e) { await log("aiqfome", "conferência", false, `${id}: ${(e as Error).message}`); }
    } else {
      const { count } = await db.from("integracao_log").select("id", { count: "exact", head: true }).eq("plataforma", "aiqfome").eq("acao", "pedido faltando").like("detalhe", `${id}%`);
      if (!count) await log("aiqfome", "pedido faltando", false, `${id} (${o.user_name ?? "cliente"}, ${o.created_at ?? "?"}) está no aiqfome e não entrou no painel`);
    }
  }
}

// Repescagem: pedido avisado pelo app nas últimas 6 h que ainda não entrou (a busca falhou na hora) é buscado de novo
// a cada ~2 min, até 15 tentativas.
async function repescar(cfg: Cfg) {
  const desde = new Date(Date.now() - 6 * 3600000).toISOString();
  const { data: avisos } = await db.from("integracao_log").select("detalhe").eq("plataforma", cfg.plataforma).eq("acao", "aviso recebido").gte("em", desde).limit(300);
  const ids = new Set<string>();
  for (const a of avisos ?? []) for (const m of String(a.detalhe ?? "").match(/pedidos: ([\w,-]+)/)?.[1]?.split(",") ?? []) if (m && m !== "nenhum") ids.add(m);
  if (!ids.size) return;
  const { data: ja } = await db.from("pedidos").select("api_pedido_id").eq("canal", cfg.plataforma).in("api_pedido_id", [...ids]);
  for (const r of ja ?? []) ids.delete(r.api_pedido_id);
  for (const id of ids) {
    const { data: tent } = await db.from("integracao_log").select("em").eq("plataforma", cfg.plataforma).eq("acao", "repescagem").like("detalhe", `${id}%`).gte("em", desde).order("id", { ascending: false }).limit(15);
    if ((tent?.length ?? 0) >= 15 || (tent?.[0] && Date.now() - new Date(tent[0].em).getTime() < 110000)) continue;
    try {
      await criarPedido(cfg, id);
      const ok = !!(await pedidoDoApp(cfg, id));
      await log(cfg.plataforma, "repescagem", ok, ok ? `${id}: pedido buscado de novo e lançado` : `${id}: o app respondeu, mas o pedido não foi gravado`);
    }
    catch (err) { await log(cfg.plataforma, "repescagem", false, `${id}: ${(err as Error).message}`); }
  }
}

// Recuperação: pedido avisado nos últimos 7 dias, com o último aviso há mais de 1 h, que nunca entrou
// (ex.: os que foram barrados pela trava do número repetido). Entra com o status final, na data original.
// Roda no máximo a cada 20 min; cada pedido é tentado até 5 vezes.
async function recuperarAntigos(cfg: Cfg) {
  const { data: ult } = await db.from("integracao_log").select("em").eq("plataforma", cfg.plataforma).eq("acao", "recuperação").order("id", { ascending: false }).limit(1).maybeSingle();
  if (ult && Date.now() - new Date(ult.em).getTime() < 20 * 60000) return;
  const desde = new Date(Date.now() - 7 * 86400000).toISOString(), limite = Date.now() - 3600000;
  const { data: avisos } = await db.from("integracao_log").select("em,detalhe").eq("plataforma", cfg.plataforma).eq("acao", "aviso recebido").gte("em", desde).order("id").limit(2000);
  const ultimo = new Map<string, { em: string; tipo: string }>();
  for (const a of avisos ?? []) {
    const tipo = String(a.detalhe ?? "").match(/tipo: (\w+)/)?.[1] ?? "";
    for (const id of String(a.detalhe ?? "").match(/pedidos: ([\w,-]+)/)?.[1]?.split(",") ?? []) if (/^\d{12,}$/.test(id) && !/000$/.test(id)) ultimo.set(id, { em: a.em, tipo });
  }
  const candidatos = [...ultimo].filter(([, v]) => new Date(v.em).getTime() < limite);
  if (!candidatos.length) return;
  const { data: ja } = await db.from("pedidos").select("api_pedido_id").eq("canal", cfg.plataforma).in("api_pedido_id", candidatos.map(([id]) => id));
  const tem = new Set((ja ?? []).map((r) => r.api_pedido_id));
  const faltam = candidatos.filter(([id]) => !tem.has(id));
  if (!faltam.length) return;
  let ok = 0, falha = 0;
  for (const [id, v] of faltam.slice(0, 40)) {
    const { count } = await db.from("integracao_log").select("id", { count: "exact", head: true }).eq("plataforma", cfg.plataforma).eq("acao", "recuperar pedido").like("detalhe", `${id}%`);
    if ((count ?? 0) >= 5) continue;
    const status = /cancel/i.test(v.tipo) ? "cancelado" : "entregue";
    try { await criarPedido(cfg, id, { status }); ok++; }
    catch (e) { falha++; await log(cfg.plataforma, "recuperar pedido", false, `${id}: ${(e as Error).message}`); }
  }
  await log(cfg.plataforma, "recuperação", falha === 0, `${ok} pedido(s) antigo(s) recuperado(s)${falha ? `, ${falha} com erro` : ""}`);
}

// Status que o painel mandou e o app recusou por instabilidade/login: tenta de novo (pedidos das últimas 6 h, a cada ~2 min, até 5 vezes)
async function reenviarStatus(cfg: Cfg) {
  const desde = new Date(Date.now() - 6 * 3600000).toISOString();
  const { data: peds } = await db.from("pedidos").select("*").eq("canal", cfg.plataforma).not("api_pedido_id", "is", null).gte("criado_em", desde)
    .in("status", ["novo", "preparo", "pronto", "saiu", "entregue", "cancelado"]).limit(100);
  // aceite automático que falhou (app fora do ar na hora): tenta aceitar de novo
  for (const p of (peds ?? []).filter((x) => x.status === "novo" && cfg.confirmar_auto)) {
    const { data: falhas } = await db.from("integracao_log").select("em").eq("pedido_id", p.id).eq("acao", "confirmar").eq("ok", false).order("id", { ascending: false }).limit(5);
    if (!falhas?.length || falhas.length >= 5 || Date.now() - new Date(falhas[0].em).getTime() < 60000) continue;
    try { await confirmarNoApp(cfg, p); await db.from("pedidos").update({ status: "preparo", api_sincronizado: "preparo" }).eq("id", p.id); await log(cfg.plataforma, "confirmar", true, `#${p.numero} (aceito na nova tentativa)`, p.id); }
    catch (e) { await log(cfg.plataforma, "confirmar", false, (e as Error).message, p.id); }
  }
  const ordem = ["novo", "preparo", "pronto", "saiu", "entregue"];
  for (const p of (peds ?? []).filter((x) => x.status !== "novo")) {
    const sinc = p.api_sincronizado ?? "novo";
    if (sinc === p.status || sinc === "cancelado") continue;
    if (p.status !== "cancelado" && ordem.indexOf(sinc) >= ordem.indexOf(p.status)) continue;
    // só reenvia o que já falhou antes (o envio normal acontece na hora pelo painel)
    const { data: falhas } = await db.from("integracao_log").select("em").eq("pedido_id", p.id).eq("acao", `status ${p.status}`).eq("ok", false).order("id", { ascending: false }).limit(5);
    if (!falhas?.length || falhas.length >= 5 || Date.now() - new Date(falhas[0].em).getTime() < 110000) continue;
    try { await enviarStatus(cfg, p, p.status); await log(cfg.plataforma, `status ${p.status}`, true, `#${p.numero} (reenviado)`, p.id); }
    catch (e) { await log(cfg.plataforma, `status ${p.status}`, false, (e as Error).message, p.id); }
  }
}

async function sincronizar(cfg: Cfg) {
  await reenviarStatus(cfg).catch((e) => log(cfg.plataforma, "reenvio de status", false, (e as Error).message));
  if (cfg.plataforma === "99food") {
    await repescar(cfg).catch((e) => log("99food", "repescagem", false, (e as Error).message));
    await recuperarAntigos(cfg).catch((e) => log("99food", "recuperação", false, (e as Error).message));
  }
  let evs: Evento[];
  try { evs = await buscarEventos(cfg); }
  catch (e) {
    if (cfg.plataforma === "aiqfome" && e instanceof ErroApp && e.status === 403) {
      if (/onboarding/i.test(e.message)) await onboardingAiq(cfg).catch((x) => log("aiqfome", "onboarding", false, (x as Error).message));
      else await diagnosticoAiq(cfg).catch(() => {});
    }
    throw e;
  }
  if (cfg.plataforma === "aiqfome" && Math.floor(Date.now() / 30000) % 4 === 0)
    await conferirPedidosAiq(cfg).catch((e) => logLimitado("aiqfome", "conferência", (e as Error).message));
  const feitos: Evento[] = [];
  for (const e of evs) {
    try { await processar(cfg, e); feitos.push(e); }
    catch (err) {
      // pedido novo que ainda não entrou: NÃO dá baixa no aviso — o app manda de novo e a gente tenta outra vez (até 2 h)
      const c = String(e.codigo || "").toUpperCase(), criado = new Date((e.bruto as any)?.createdAt ?? Date.now()).getTime();
      if ((NOVO.has(c) || CONFIRMOU.has(c)) && !(Date.now() - criado > 2 * 3600000)) { await logLimitado(cfg.plataforma, `evento ${e.codigo}`, `${(err as Error).message} (vou tentar de novo)`); continue; }
      await log(cfg.plataforma, `evento ${e.codigo}`, false, (err as Error).message); if (!(err instanceof ErroApp) || (err.status >= 400 && err.status < 500)) feitos.push(e); }
  }
  await confirmarEventos(cfg, feitos); // reconhece o que foi tratado (o resto volta no próximo polling)
  return evs.length;
}

// ---------------------------------------------------------------- painel → app
async function confirmarNoApp(cfg: Cfg, p: any) {
  if (cfg.plataforma === "ifood") return chamar(cfg, "POST", `/order/v1.0/orders/${p.api_pedido_id}/confirm`);
  return chamar(cfg, "POST", `/v1/orders/${p.api_pedido_id}/confirm`, { reason: "Pedido aceito", createdAt: new Date().toISOString(), orderExternalCode: String(p.numero), preparationTime: 30 });
}
async function enviarStatus(cfg: Cfg, p: any, status: string) {
  const id = p.api_pedido_id, ifood = cfg.plataforma === "ifood";
  const ignorar4xx = async (f: () => Promise<unknown>) => { try { await f(); } catch (e) { if (!(e instanceof ErroApp && e.status >= 400 && e.status < 500)) throw e; } };
  if (status === "preparo") {
    if (!["preparo", "pronto", "saiu", "entregue"].includes(p.api_sincronizado ?? "")) await confirmarNoApp(cfg, p);
    if (ifood) await ignorar4xx(() => chamar(cfg, "POST", `/order/v1.0/orders/${id}/startPreparation`));
  } else if (status === "pronto") {
    if (p.tipo === "entrega" && !p.entrega_pelo_app) return; // entrega própria: o próximo passo é "saiu"
    if (ifood) await chamar(cfg, "POST", `/order/v1.0/orders/${id}/readyToPickup`);
    else {
      try { await chamar(cfg, "POST", `/v1/orders/${id}/readyForPickup`, {}); }
      catch (e) { if (e instanceof ErroApp && e.status === 404 && /route|could not be found|not found/i.test(e.message)) await chamar(cfg, "POST", `/v1/orders/${id}/ready-for-pickup`, {}); else throw e; }
    }
  } else if (status === "saiu") {
    if (p.entrega_pelo_app) return; // quem leva é o app
    if (ifood) await chamar(cfg, "POST", `/order/v1.0/orders/${id}/dispatch`);
    else await chamar(cfg, "POST", `/v1/orders/${id}/dispatch`, {});
  } else if (status === "cancelado") {
    const motivo = texto(p.motivo_cancelamento || "Cancelado pela loja", 250);
    if (ifood) {
      let codigo = "501";
      try { const { dados } = await chamar(cfg, "GET", `/order/v1.0/orders/${id}/cancellationReasons`); if (Array.isArray(dados) && dados[0]?.cancelCodeId) codigo = dados[0].cancelCodeId; } catch { /* usa o padrão */ }
      await chamar(cfg, "POST", `/order/v1.0/orders/${id}/requestCancellation`, { reason: motivo, cancellationCode: codigo });
    } else await chamar(cfg, "POST", `/v1/orders/${id}/requestCancellation`, { reason: motivo, code: "SYSTEMIC_ISSUES", mode: "AUTO" });
  } else if (status === "entregue" && (cfg.plataforma === "aiqfome" || cfg.plataforma === "99food")) {
    if (p.tipo !== "entrega" || p.entrega_pelo_app) return; // retirada / entrega do app: o aiqfome conclui
    if (!["saiu"].includes(p.api_sincronizado ?? "")) await ignorar4xx(() => chamar(cfg, "POST", `/v1/orders/${id}/dispatch`, {}));
    await chamar(cfg, "POST", `/v1/orders/${id}/delivered`, {});
  } else return; // entregue: o app conclui sozinho (ou pelo código de entrega)
  await db.from("pedidos").update({ api_sincronizado: status }).eq("id", p.id);
}

async function verificarCodigo(cfg: Cfg, p: any, codigo: string): Promise<boolean> {
  if (cfg.plataforma !== "ifood") return true; // Open Delivery: o código é conferido no próprio app
  try {
    const { dados } = await chamar(cfg, "POST", `/order/v1.0/orders/${p.api_pedido_id}/verifyDeliveryCode`, { code: codigo });
    return dados?.valid !== false && dados?.success !== false;
  } catch (e) {
    // o iFood responde 400 "Confirmation code is invalid" quando o código está errado
    if (e instanceof ErroApp && [400, 404, 409, 422].includes(e.status) && /invalid|inv[aá]lid|NOT_FOUND/i.test(e.message)) return false;
    throw e;
  }
}

// ---------------------------------------------------------------- entrada
async function config(plataforma: string): Promise<Cfg | null> {
  const { data } = await db.from("integracoes").select("*").eq("plataforma", plataforma).maybeSingle();
  return data as Cfg | null;
}
async function segredoOk(s: unknown) {
  const { data } = await db.from("config_privada").select("segredo").eq("id", 1).single();
  return !!data?.segredo && s === data.segredo;
}
async function ehAdmin(req: Request) {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return false;
  const { data } = await db.auth.getUser(token);
  if (!data?.user) return false;
  const { data: a } = await db.from("admins").select("user_id").eq("user_id", data.user.id).maybeSingle();
  return !!a;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method === "GET" && /\/aiqfome\/v1\/merchant/.test(new URL(req.url).pathname)) {
    const { data: l } = await db.from("loja").select("nome,descricao,whatsapp,endereco").eq("id", 1).maybeSingle();
    return json({ id: "marmitaria-central", name: l?.nome ?? "Marmitaria Central", description: l?.descricao ?? "", phone: l?.whatsapp ?? "", address: l?.endereco ?? "", status: "AVAILABLE" });
  }
  if (req.method !== "POST") return json({ erro: "Método não permitido" }, 405);
  const url = new URL(req.url);
  const bruto = await req.text();
  // números enormes (ids de pedido do 99Food) viram texto antes de ler, senão perdem os últimos dígitos
  let b: any = {}; try { b = bruto ? JSON.parse(bruto.replace(/("[^"\\]*"\s*:\s*)(-?\d{16,})(?=\s*[,}\]])/g, '$1"$2"')) : {}; } catch { return json({ erro: "JSON inválido" }, 400); }

  // Open Delivery empurrando evento (webhook)
  const webhookDe = url.searchParams.get("plataforma");
  if (webhookDe) {
    const cfg = await config(webhookDe);
    if (!cfg?.ativo || !cfg.client_secret) return json({ erro: "integração desligada" }, 404);
    const assinatura = (req.headers.get("x-app-signature") ?? req.headers.get("x-signature") ?? "").trim().replace(/^sha256=/i, "");
    const hex = await hmacHex(cfg.client_secret, bruto);
    const b64 = btoa(String.fromCharCode(...(hex.match(/../g) ?? []).map((h) => parseInt(h, 16))));
    const assinado = !!assinatura && (assinatura.toLowerCase() === hex || assinatura === b64);
    const lista = Array.isArray(b) ? b : [b];
    if (!assinado) {
      // Aviso sem assinatura (a 99Food manda no formato próprio: {app_id, app_shop_id, type, data:{order_id}}).
      // O pedido em si sempre é buscado na API do app com o nosso login, então só entra pedido que existe de verdade.
      const estrutura = (o: any, n = 0): string => o && typeof o === "object" && n < 3
        ? (Array.isArray(o) ? `[${o.length ? estrutura(o[0], n + 1) : ""}]` : `{${Object.keys(o).slice(0, 25).map((k) => k + (o[k] && typeof o[k] === "object" ? ":" + estrutura(o[k], n + 1) : "")).join(",")}}`) : "";
      const ids: string[] = [];
      const achar = (o: any, n = 0) => {
        if (!o || typeof o !== "object" || n > 4) return;
        for (const [k, v] of Object.entries(o)) {
          if (/^(order_?id|orderid|id_pedido)$/i.test(k) && (typeof v === "string" || typeof v === "number")) ids.push(String(v));
          else if (v && typeof v === "object") achar(v, n + 1);
        }
      };
      achar(b);
      const tipo = String(b.type ?? b.eventType ?? b.event ?? b.data?.type ?? "");
      // o aviso é da nossa loja? (o app_id é o começo do client_id; a loja é o resto do client_id ou o merchant_id)
      const [appId, ...resto] = String(cfg.client_id ?? "").split("_");
      const daLoja = !!b.app_id && String(b.app_id) === appId && (!b.app_shop_id || [resto.join("_"), String(cfg.merchant_id ?? "")].includes(String(b.app_shop_id)));
      if (!ids.length) {
        // aviso sem pedido (ex.: shopStatus = a loja abriu/fechou no app): é informativo, não é erro. Registra uma vez só.
        const d = b.data ?? {};
        const aberta = /open|online|^1$/i.test(String(d.store_status ?? d.biz_status ?? ""));
        const texto = /shop|store/i.test(tipo)
          ? `Situação da loja no app: ${d.store_status ?? d.biz_status ?? "?"}${aberta ? " (aberta)" : ""}${d.store_unavailable_reason ? ` · motivo: ${d.store_unavailable_reason}` : ""}`
          : `Aviso sem pedido (tipo ${tipo || "?"})`;
        const { data: ult } = await db.from("integracao_log").select("em,detalhe").eq("plataforma", webhookDe).eq("acao", "aviso da loja").order("id", { ascending: false }).limit(1).maybeSingle();
        if (!ult || ult.detalhe !== texto || Date.now() - new Date(ult.em).getTime() > 10 * 60000) await log(webhookDe, "aviso da loja", true, texto);
        return json({ ok: true }, 200);
      }
      await log(webhookDe, "aviso recebido", true, `tipo: ${tipo || "?"}; pedidos: ${[...new Set(ids)].join(",")}${daLoja ? "" : `; loja não confere (app ${b.app_id ?? "?"} / loja ${b.app_shop_id ?? "?"})`}; formato: ${estrutura(b)}`);
      const codigo = codigoNativo(tipo);
      for (const id of [...new Set(ids)]) {
        if (id.length > 40 || !/^[\w-]+$/.test(id)) continue;
        try {
          if (!(await pedidoDoApp(cfg, id))) await criarPedido(cfg, id);
          // mudança de status só vale quando o aviso é da nossa loja (e nunca volta o pedido para trás)
          if (codigo && !NOVO.has(codigo) && daLoja) await processar(cfg, { id: `${tipo}-${id}`, codigo, pedidoId: id, bruto: {} });
        } catch (err) { await log(webhookDe, `aviso ${tipo}`, false, `pedido ${id}: ${(err as Error).message}`); }
      }
      return json({ ok: true }, 200);
    }
    for (const e of lista) {
      try { await processar(cfg, { id: e.eventId ?? e.id, codigo: e.eventType, pedidoId: e.orderId, bruto: e }); }
      catch (err) { await log(webhookDe, `webhook ${e.eventType}`, false, (err as Error).message); }
    }
    return json({ ok: true }, 202);
  }

  try {
    if (b.acao === "sincronizar") {
      // agendador (segredo) ou o painel logado, quando percebe que o agendador parou
      if (!(b.segredo && await segredoOk(b.segredo)) && !(await ehAdmin(req))) return json({ erro: "não autorizado" }, 401);
      const { data: cfgs } = await db.from("integracoes").select("*").eq("ativo", true);
      const resumo: Record<string, unknown> = {};
      await Promise.all(((cfgs ?? []) as Cfg[]).map(async (cfg) => { // cada app por si: um lento não atrasa os outros
        try {
          resumo[cfg.plataforma] = await sincronizar(cfg);
          await db.from("integracoes").update({ ultimo_sync: new Date().toISOString(), ultimo_erro: null }).eq("plataforma", cfg.plataforma);
        } catch (e) {
          resumo[cfg.plataforma] = (e as Error).message;
          await db.from("integracoes").update({ ultimo_erro: (e as Error).message.slice(0, 500), ultimo_erro_em: new Date().toISOString() }).eq("plataforma", cfg.plataforma);
        }
      }));
      return json({ ok: true, resumo });
    }

    if (b.acao === "status") {
      if (!(await segredoOk(b.segredo))) return json({ erro: "não autorizado" }, 401);
      const { data: p } = await db.from("pedidos").select("*").eq("id", b.pedido_id).maybeSingle();
      if (!p?.api_pedido_id) return json({ ok: true, ignorado: true });
      const cfg = await config(p.canal);
      if (!cfg?.ativo) return json({ ok: true, ignorado: true });
      try { await enviarStatus(cfg, p, String(b.status)); await log(cfg.plataforma, `status ${b.status}`, true, `#${p.numero}`, p.id); }
      catch (e) { await log(cfg.plataforma, `status ${b.status}`, false, (e as Error).message, p.id); return json({ ok: false, erro: (e as Error).message }, 502); }
      return json({ ok: true });
    }

    if (b.acao === "verificar_codigo") {
      const { data: ent } = await db.from("entregadores").select("id").eq("token", String(b.token ?? "")).eq("ativo", true).maybeSingle();
      if (!ent) return json({ ok: false, erro: "Link inválido." }, 401);
      const { data: p } = await db.from("pedidos").select("*").eq("id", b.pedido_id).eq("entregador_id", ent.id).maybeSingle();
      if (!p || !["pronto", "saiu"].includes(p.status)) return json({ ok: false, erro: "Esse pedido não está mais com você." });
      const cfg = await config(p.canal);
      if (!cfg?.ativo) return json({ ok: false, erro: "A integração com o app está desligada. Peça para a loja finalizar." });
      const codigo = String(b.codigo ?? "").replace(/\D/g, "");
      let valido = false;
      try { valido = await verificarCodigo(cfg, p, codigo); }
      catch (e) { await log(cfg.plataforma, "código de entrega", false, (e as Error).message, p.id); return json({ ok: false, erro: "Não consegui falar com o app agora. Tente de novo." }); }
      if (!valido) { await log(cfg.plataforma, "código de entrega", false, "código errado", p.id); return json({ ok: false, erro: "Código errado. Confira com o cliente." }); }
      await db.from("pedidos").update({ status: "entregue", api_sincronizado: "entregue", entregue_com_codigo: true }).eq("id", p.id);
      await log(cfg.plataforma, "código de entrega", true, `#${p.numero}`, p.id);
      return json({ ok: true });
    }

    if (b.acao === "aiqfome_autorizar") {
      if (!(await ehAdmin(req))) return json({ erro: "não autorizado" }, 401);
      const cfg = await config("aiqfome");
      if (!cfg?.client_id || !cfg.client_secret) return json({ ok: false, erro: "Salve o Client ID e o Client Secret do aiqfome antes de autorizar." }, 400);
      const code = String(b.code ?? "").trim();
      if (!code) return json({ ok: false, erro: "Código de autorização ausente." }, 400);
      try { await tokenMagalu(cfg, { grant_type: "authorization_code", code }); }
      catch (e) { await log("aiqfome", "autorizar loja", false, (e as Error).message); return json({ ok: false, erro: (e as Error).message }, 400); }
      await db.from("integracoes").update({ ativo: true, ultimo_erro: null, atualizado_em: new Date().toISOString() }).eq("plataforma", "aiqfome");
      await log("aiqfome", "autorizar loja", true, "Loja autorizada pelo ID Magalu");
      await onboardingAiq(cfg, true).catch((x) => log("aiqfome", "onboarding", false, (x as Error).message));
      return json({ ok: true });
    }

    if (b.acao === "testar") {
      if (!(await ehAdmin(req))) return json({ erro: "não autorizado" }, 401);
      const cfg = await config(String(b.plataforma));
      if (!cfg) return json({ erro: "app desconhecido" }, 400);
      cfg.token = null; cfg.token_expira = null;
      await obterToken(cfg);
      let info = "Login no app OK.";
      if (cfg.plataforma === "aiqfome") {
        const { status, dados } = await chamar(cfg, "GET", "/v1/events:polling");
        const evs: any[] = Array.isArray(dados) ? dados : (dados?.events ?? []);
        const tipos: Record<string, number> = {};
        for (const e of evs) tipos[e.eventType] = (tipos[e.eventType] ?? 0) + 1;
        info += ` Busca de pedidos respondeu ${status} com ${evs.length} evento(s)${evs.length ? ` (${Object.entries(tipos).map(([k, v]) => `${k}: ${v}`).join(", ")})` : ""}.`;
        try { const r2 = await chamar(cfg, "GET", "/v1/events:polling?eventType=CREATED"); const n = Array.isArray(r2.dados) ? r2.dados.length : (r2.dados?.events?.length ?? 0); info += ` Só pedidos novos: ${r2.status} com ${n}.`; }
        catch (e) { info += ` Só pedidos novos: ${(e as Error).message.slice(0, 120)}.`; }
        try { const ls = await lojasDoAiq(cfg); info += ` Lojas: ${ls.map((l) => `${l.id} ${l.nome}`).join("; ") || "nenhuma"} (salva: ${cfg.merchant_id ?? "-"}).`; }
        catch (e) { info += ` Lojas: ${(e as Error).message.slice(0, 120)}.`; }
        try { lojasAiq = null; await conferirPedidosAiq(cfg); info += " Conferência da lista de pedidos rodou."; }
        catch (e) { info += ` Conferência: ${(e as Error).message.slice(0, 160)}.`; }
      }
      if (cfg.plataforma === "ifood" && cfg.merchant_id) {
        try {
          const { dados } = await chamar(cfg, "GET", `/merchant/v1.0/merchants/${cfg.merchant_id}/status`);
          const st = Array.isArray(dados) ? dados.map((x: any) => `${x.operation ?? ""}: ${x.state ?? x.available ?? ""}`).join(", ") : "";
          info += st ? ` Loja: ${st}` : "";
        } catch (e) {
          if (!(e instanceof ErroApp && e.status === 403)) throw e;
          info += " (O iFood não liberou a consulta do status da loja para este app — isso não atrapalha os pedidos.)";
        }
      }
      await log(cfg.plataforma, "testar", true, info);
      return json({ ok: true, info });
    }

    return json({ erro: "ação desconhecida" }, 400);
  } catch (e) {
    return json({ ok: false, erro: (e as Error).message }, 500);
  }
});
