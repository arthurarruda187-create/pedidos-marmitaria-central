// Função "avisar-whatsapp": manda a mensagem de status do pedido no WhatsApp do cliente (Evolution API no PC da loja, ou Z-API).
// Chamada pelo gatilho do banco (com o segredo interno) ou pelo painel (teste, com o login do dono).
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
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

// Textos padrão (o dono pode mudar no painel). Variáveis: {nome} {numero} {loja} {total} {link} {tempo} {entregador} {motivo} {pix}
export const PADRAO: Record<string, string> = {
  novo: "Olá, {nome}! 😊 Recebemos seu pedido *#{numero}* na *{loja}*.\nTotal: *{total}*\n{pix}Acompanhe aqui: {link}",
  preparo: "👨‍🍳 {nome}, seu pedido *#{numero}* foi aceito e já está sendo preparado! Previsão: {tempo}.",
  pronto: "✅ {nome}, seu pedido *#{numero}* está pronto! Pode vir buscar. 🏪",
  saiu: "🛵 {nome}, seu pedido *#{numero}* saiu para entrega{entregador}! Já já chega aí.{codigo}",
  entregue: "🎉 Pedido *#{numero}* entregue. Bom apetite, {nome}!\nConta pra gente como foi: {link}",
  cancelado: "❌ {nome}, seu pedido *#{numero}* foi cancelado.{motivo}\nQualquer dúvida, é só responder esta mensagem.",
};

const brl = (v: unknown) => "R$ " + Number(v || 0).toFixed(2).replace(".", ",");
const fone = (t: string) => { const d = String(t || "").replace(/\D/g, ""); return d.length >= 12 ? d : "55" + d; };

function montar(modelo: string, p: any, loja: any, ent: any) {
  const link = `${(loja.site_url || "").replace(/\/$/, "")}/?pedido=${p.id}`;
  const pix = p.pagamento === "pix_entrega" && loja.chave_pix
    ? `\n💠 *Pagamento por Pix*\nChave: *${loja.chave_pix}*${loja.nome_pix ? `\nNome: ${loja.nome_pix}` : ""}\nValor: *${brl(p.total)}*\nDepois é só mandar o comprovante aqui.\n\n` : "";
  const vars: Record<string, string> = {
    nome: String(p.cliente_nome || "").split(" ")[0], numero: String(p.numero), loja: loja.nome, total: brl(p.total), link,
    tempo: p.tipo === "entrega" ? loja.tempo_entrega : loja.tempo_retirada,
    entregador: ent?.nome ? ` com ${ent.nome}` : "", motivo: p.motivo_cancelamento ? `\nMotivo: ${p.motivo_cancelamento}` : "", pix,
    codigo: p.codigo_entrega ? `\n\n🔐 Código de entrega: *${p.codigo_entrega}*\nFale este código para o entregador só quando receber o pedido.` : "",
  };
  return modelo.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? "").replace(/\n{3,}/g, "\n\n").trim();
}

// ---------- Evolution API (no PC da loja, exposta por um túnel) ----------
const INSTANCIA_PADRAO = "marmitaria";
class ErroEvo extends Error { constructor(m: string, public status = 0) { super(m); } }

async function evo(cfg: any, metodo: string, caminho: string, corpo?: unknown) {
  if (!cfg?.evo_url) throw new ErroEvo("O PC do WhatsApp ainda não se conectou. Confira se ele está ligado com o Docker aberto.");
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 20000);
  let r: Response;
  try {
    r = await fetch(cfg.evo_url.replace(/\/$/, "") + caminho, {
      method: metodo, signal: ctl.signal,
      headers: { "Content-Type": "application/json", apikey: cfg.zapi_token },
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
    });
  } catch {
    throw new ErroEvo("Não consegui falar com o PC do WhatsApp (desligado, sem internet ou Docker fechado).");
  } finally { clearTimeout(t); }
  const d: any = await r.json().catch(() => ({}));
  if (!r.ok || d?.error === true) {
    const bruto = d?.response?.message ?? d?.message ?? d?.error ?? "";
    const m = (Array.isArray(bruto) ? bruto : [bruto]).map((x: unknown) => typeof x === "string" ? x : JSON.stringify(x)).join(" ");
    if (r.status === 401) throw new ErroEvo("A chave da Evolution está errada. Copie de novo com o VER-CHAVE no PC.", 401);
    if ([502, 503, 530].includes(r.status)) throw new ErroEvo("O PC do WhatsApp não respondeu (túnel caiu). Ele se reconecta sozinho em 1 minuto.", r.status);
    throw new ErroEvo(`Evolution respondeu ${r.status} ${String(m)}`.trim(), r.status);
  }
  return d;
}

async function evoEstado(cfg: any): Promise<string> {
  try { const d = await evo(cfg, "GET", `/instance/connectionState/${cfg.zapi_instancia || INSTANCIA_PADRAO}`); return d?.instance?.state || "close"; }
  catch (e) { if (e instanceof ErroEvo && e.status === 404) return "inexistente"; throw e; }
}

async function evoConectar(cfg: any) {
  const nome = cfg.zapi_instancia || INSTANCIA_PADRAO;
  const estado = await evoEstado(cfg);
  if (estado === "open") return { estado };
  let d: any;
  if (estado === "inexistente") {
    d = await evo(cfg, "POST", "/instance/create", { instanceName: nome, integration: "WHATSAPP-BAILEYS", qrcode: true });
    d = d?.qrcode ?? {};
    if (!d.base64) { await new Promise((r) => setTimeout(r, 2500)); d = await evo(cfg, "GET", `/instance/connect/${nome}`); }
  } else d = await evo(cfg, "GET", `/instance/connect/${nome}`);
  if (d?.instance?.state === "open") return { estado: "open" };
  return { estado: "qr", qr: d?.base64 || null };
}

// Quando o PC liga, a Evolution às vezes sobe com o WhatsApp "parado": tudo responde
// 500 "Cannot read properties of undefined (reading 'onWhatsApp')" até alguém clicar em Conectar.
// Aqui a própria função manda reconectar (a sessão salva volta sem QR Code) e espera ficar pronto.
const parado = (e: unknown) => e instanceof ErroEvo && e.status >= 500 && /of undefined|of null|Connection Closed/i.test(e.message);
async function religar(cfg: any): Promise<boolean> {
  const inst = cfg.zapi_instancia || INSTANCIA_PADRAO;
  await evo(cfg, "GET", `/instance/connect/${inst}`).catch(() => {});
  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    if ((await evoEstado(cfg).catch(() => "")) === "open") { await new Promise((r) => setTimeout(r, 1500)); return true; }
  }
  return false;
}

// A cada 5 min (junto com o sinal de vida do PC): confere se o WhatsApp está de pé e manda de novo o que falhou
// na última meia hora — só se o pedido ainda estiver na mesma situação da mensagem.
async function cuidarDoWhats(cfg: any, loja: any) {
  if (!loja?.whatsapp_auto) return;
  const estado = await evoEstado(cfg).catch(() => "offline");
  if (estado === "offline" || estado === "inexistente") return;
  if (estado !== "open" && !(await religar(cfg))) return;
  const { data: ms } = await db.from("mensagens_whatsapp").select("id,pedido_id,status,telefone,texto,erro").eq("ok", false)
    .gte("criado_em", new Date(Date.now() - 30 * 60000).toISOString()).neq("status", "pix").order("id").limit(12);
  for (const m of ms ?? []) {
    if (!m.telefone || !m.texto || /não tem WhatsApp|outro número/i.test(m.erro ?? "")) continue;
    const { data: p } = await db.from("pedidos").select("status").eq("id", m.pedido_id).maybeSingle();
    if (p?.status !== m.status) continue;
    const { data: minha } = await db.from("mensagens_whatsapp").update({ ok: null, erro: "reenviando" }).eq("id", m.id).eq("ok", false).select("id");
    if (!minha?.length) continue; // outra chamada já pegou
    try { await enviar(cfg, m.telefone, m.texto); await db.from("mensagens_whatsapp").update({ ok: true, erro: null }).eq("id", m.id); }
    catch (err) { await db.from("mensagens_whatsapp").update({ ok: false, erro: (err as Error).message.slice(0, 300) }).eq("id", m.id); }
  }
}

function iguais(a: string, b: string) {
  if (!a || !b || a.length !== b.length) return false;
  let x = 0; for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}

// O número de WhatsApp (jid) é do mesmo telefone? Compara o DDD e os 8 últimos dígitos
// (o WhatsApp às vezes guarda celular brasileiro sem o 9 da frente).
function mesmoTelefone(pedido: string, jid: string) {
  const a = fone(pedido), b = String(jid || "").split("@")[0].replace(/\D/g, "");
  if (!a || !b) return false;
  const ddd = (x: string) => x.startsWith("55") ? x.slice(2, 4) : "";
  return ddd(a) === ddd(b) && a.slice(-8) === b.slice(-8);
}
async function enviarEvolution(cfg: any, telefone: string, texto: string) {
  const inst = cfg.zapi_instancia || INSTANCIA_PADRAO;
  // 1) pergunta ao WhatsApp qual é o número certo desse telefone e só manda se for o mesmo telefone do pedido
  let destino = fone(telefone);
  try {
    const r = await evo(cfg, "POST", `/chat/whatsappNumbers/${inst}`, { numbers: [destino] });
    const item = Array.isArray(r) ? r[0] : null;
    if (item && item.exists === false) throw new Error("Esse número não tem WhatsApp.");
    if (item?.jid) {
      if (String(item.jid).endsWith("@s.whatsapp.net") && !mesmoTelefone(telefone, item.jid))
        throw new Error(`Não enviei: o WhatsApp devolveu outro número (${String(item.jid).split("@")[0]}) para ${destino}.`);
      if (String(item.jid).endsWith("@s.whatsapp.net")) destino = String(item.jid).split("@")[0];
    }
  } catch (e) {
    if (parado(e) && !(await religar(cfg))) throw new Error("WhatsApp desconectado no PC — clique em Conectar WhatsApp no painel e leia o QR Code.");
    if (!(e instanceof ErroEvo)) throw e; /* se a consulta falhar, segue com o número digitado */ }
  // 2) manda (repete uma vez quando a Evolution dá o erro interno "Cannot read properties of undefined")
  let res: any;
  for (let t = 1; ; t++) {
    try { res = await evo(cfg, "POST", `/message/sendText/${inst}`, { number: destino, text: texto, delay: 1200 }); break; }
    catch (e) {
      if (t === 1 && parado(e) && await religar(cfg)) continue;
      throw e;
    }
  }
  // 3) confere para quem foi de verdade; se foi para outro número, apaga na hora e avisa
  const jid = String(res?.key?.remoteJidAlt && String(res.key.remoteJid).endsWith("@lid") ? res.key.remoteJidAlt : res?.key?.remoteJid ?? "");
  if (jid.endsWith("@s.whatsapp.net") && !mesmoTelefone(telefone, jid)) {
    await evo(cfg, "DELETE", `/chat/deleteMessageForEveryone/${inst}`, { id: res.key.id, remoteJid: res.key.remoteJid, fromMe: true }).catch(() => {});
    throw new Error(`A mensagem foi parar em outro número (${jid.split("@")[0]}) e foi apagada. Telefone do pedido: ${telefone}.`);
  }
  return res;
}

async function enviar(cfg: any, telefone: string, texto: string) {
  if (cfg?.zapi_tipo === "evolution") {
    if (!cfg.zapi_token) throw new Error("Cole a chave da Evolution no painel.");
    try {
      return await enviarEvolution(cfg, telefone, texto);
    } catch (e) {
      if (e instanceof ErroEvo && e.status !== 401 && e.status < 500 && e.status > 0) {
        const st = await evoEstado(cfg).catch(() => "");
        if (st && st !== "open") throw new Error("WhatsApp desconectado no PC — clique em Conectar WhatsApp no painel e leia o QR Code.");
        if (/exists.*false|not.*exist|number/i.test(e.message)) throw new Error("Esse número não tem WhatsApp.");
      }
      throw e;
    }
  }
  if (!cfg?.zapi_instancia || !cfg?.zapi_token) throw new Error("Z-API não configurada no painel.");
  if (cfg.zapi_tipo !== "classica") {
    // Z-API Omni: POST /v1/channels/{id}/messages com Authorization: Bearer <chave>
    const omni = Deno.env.get("ZAPI_OMNI_URL") ?? "https://api.omni.z-api.io";
    const corpo = JSON.stringify({ recipient: { identifier: fone(telefone) }, content: { type: "TEXT", body: { message: texto } } });
    let ultimo = "";
    for (const url of [`${omni}/v1/channels/${cfg.zapi_instancia}/messages`, `${omni}/hermitage/v1/channels/${cfg.zapi_instancia}/messages`]) {
      const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${cfg.zapi_token}` }, body: corpo });
      const d = await r.json().catch(() => ({}));
      if (r.ok) return d;
      ultimo = `${r.status} ${d.message || d.error || ""}`.trim();
      if (r.status === 422) throw new Error("WhatsApp desconectado na Z-API — leia o QR Code de novo.");
      if (![401, 403, 404, 405].includes(r.status)) break;
    }
    throw new Error("Z-API Omni recusou: " + ultimo);
  }
  const r = await fetch(`${Deno.env.get("ZAPI_URL") ?? "https://api.z-api.io"}/instances/${cfg.zapi_instancia}/token/${cfg.zapi_token}/send-text`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(cfg.zapi_client_token ? { "Client-Token": cfg.zapi_client_token } : {}) },
    body: JSON.stringify({ phone: fone(telefone), message: texto, delayTyping: 2 }),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.error) throw new Error(d.error || d.message || `Z-API respondeu ${r.status}`);
  return d;
}

// ---------- Pix copia e cola (padrão BR Code do Banco Central, com o valor do pedido) ----------
function pixCrc(t: string) {
  let c = 0xffff;
  for (let i = 0; i < t.length; i++) { c ^= t.charCodeAt(i) << 8; for (let k = 0; k < 8; k++) c = c & 0x8000 ? (c << 1) ^ 0x1021 : c << 1; c &= 0xffff; }
  return c.toString(16).toUpperCase().padStart(4, "0");
}
function cpfValido(d: string) {
  if (!/^\d{11}$/.test(d) || /^(\d)\1+$/.test(d)) return false;
  const dv = (n: number) => { let s = 0; for (let i = 0; i < n; i++) s += Number(d[i]) * (n + 1 - i); const r = (s * 10) % 11; return r === 10 ? 0 : r; };
  return dv(9) === Number(d[9]) && dv(10) === Number(d[10]);
}
function chavePixNormal(ch: string) {
  const c = String(ch || "").trim();
  if (!c) return "";
  if (c.includes("@")) return c.toLowerCase();
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(c)) return c.toLowerCase();
  if (c.startsWith("+")) return "+" + c.replace(/\D/g, "");
  const d = c.replace(/\D/g, "");
  if (d.length === 14) return d;
  if (d.length === 11 && cpfValido(d)) return d;
  if (d.length === 10 || d.length === 11) return "+55" + d;
  if (d.length === 12 || d.length === 13) return "+" + d;
  return c;
}
const pixTexto = (t: string, max: number) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9 ]/g, "").trim().toUpperCase().slice(0, max);
export function pixCopiaCola(p: any, loja: any) {
  const chave = chavePixNormal(loja.chave_pix);
  if (!chave) return null;
  const campo = (id: string, v: string) => id + String(v.length).padStart(2, "0") + v;
  const conta = campo("00", "br.gov.bcb.pix") + campo("01", chave);
  const txid = ("MC" + p.numero + "D" + new Date(p.criado_em).toISOString().slice(5, 10).replace("-", "")).replace(/[^A-Za-z0-9]/g, "").slice(0, 25);
  const corpo = campo("00", "01") + campo("26", conta) + campo("52", "0000") + campo("53", "986") + campo("54", Number(p.total || 0).toFixed(2))
    + campo("58", "BR") + campo("59", pixTexto(loja.nome_pix || loja.nome, 25) || "LOJA") + campo("60", pixTexto(loja.cidade_pix || "Apucarana", 15))
    + campo("62", campo("05", txid || "***")) + "6304";
  return corpo + pixCrc(corpo);
}

async function ehAdmin(req: Request) {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data } = await db.auth.getUser(token);
  if (!data?.user) return false;
  const { data: a } = await db.from("admins").select("user_id").eq("user_id", data.user.id).maybeSingle();
  return !!a;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  let e: any; try { e = await req.json(); } catch { return json({ erro: "corpo inválido" }, 400); }
  const [{ data: cfg }, { data: loja }] = await Promise.all([
    db.from("config_privada").select("*").eq("id", 1).single(),
    db.from("loja").select("*").eq("id", 1).single(),
  ]);

  // O PC da loja avisa o endereço do túnel (a cada 5 min e sempre que ele muda). Autenticado pela chave da Evolution.
  if (e.evo === "registrar") {
    const url = String(e.url || "").trim().replace(/\/$/, "");
    if (!cfg || cfg.zapi_tipo !== "evolution" || !iguais(String(e.chave || ""), String(cfg.zapi_token || "")))
      return json({ erro: "chave não confere — cole a chave no painel (WhatsApp automático → Evolution)" }, 401);
    if (!/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(url)) return json({ erro: "endereço inválido" }, 400);
    const { error } = await db.from("config_privada").update({ evo_url: url, evo_visto_em: new Date().toISOString() }).eq("id", 1);
    if (error) return json({ erro: error.message }, 500);
    const tarefa = cuidarDoWhats({ ...cfg, evo_url: url }, loja).catch((x) => console.error("cuidarDoWhats", x));
    (globalThis as any).EdgeRuntime?.waitUntil?.(tarefa); // responde já e continua trabalhando
    return json({ ok: true });
  }

  // Painel: estado / QR Code / desconectar
  if (e.evo === "estado" || e.evo === "conectar" || e.evo === "sair") {
    if (!(await ehAdmin(req))) return json({ erro: "Somente o dono da loja." }, 403);
    if (cfg?.zapi_tipo !== "evolution" || !cfg?.zapi_token) return json({ erro: "Salve a chave da Evolution primeiro." }, 400);
    const base = { visto_em: cfg.evo_visto_em || null, tem_url: !!cfg.evo_url };
    try {
      if (e.evo === "estado") return json({ ...base, estado: await evoEstado(cfg) });
      if (e.evo === "conectar") return json({ ...base, ...(await evoConectar(cfg)) });
      await evo(cfg, "DELETE", `/instance/logout/${cfg.zapi_instancia || INSTANCIA_PADRAO}`).catch((x) => { if (!(x instanceof ErroEvo && x.status === 400)) throw x; });
      return json({ ...base, estado: "close" });
    } catch (err) { return json({ ...base, estado: "offline", erro: (err as Error).message }); }
  }

  // Painel: manda o Pix (copia e cola + valor) no WhatsApp do cliente
  if (e.pix_pedido_id) {
    if (!(await ehAdmin(req))) return json({ erro: "Somente a loja." }, 403);
    const { data: p } = await db.from("pedidos").select("*").eq("id", e.pix_pedido_id).single();
    if (!p) return json({ erro: "Pedido não encontrado." }, 404);
    if (!p.cliente_telefone) return json({ erro: "O pedido não tem o WhatsApp do cliente." }, 400);
    const cc = pixCopiaCola(p, loja);
    if (!cc) return json({ erro: "Cadastre a chave Pix da loja." }, 400);
    const nome = String(p.cliente_nome || "").split(" ")[0];
    const texto = `Olá, ${nome}! 😊 Pedido *#${p.numero}* na *${loja.nome}*.\nTotal: *${brl(p.total)}*\n\n💠 *Pague com Pix*: copie o código da próxima mensagem e cole no app do banco em *Pix copia e cola* (o valor já vem preenchido).${loja.nome_pix ? `\nRecebedor: ${loja.nome_pix}` : ""}\n\nDepois é só mandar o comprovante aqui. Obrigado!`;
    const { data: reg } = await db.from("mensagens_whatsapp").insert({ pedido_id: p.id, status: "pix", telefone: p.cliente_telefone, texto }).select("id").maybeSingle();
    try {
      await enviar(cfg, p.cliente_telefone, texto);
      await enviar(cfg, p.cliente_telefone, cc); // o código sozinho numa mensagem: fácil de copiar no celular
      if (reg) await db.from("mensagens_whatsapp").update({ ok: true }).eq("id", reg.id);
      return json({ ok: true });
    } catch (err) {
      if (reg) await db.from("mensagens_whatsapp").update({ ok: false, erro: (err as Error).message.slice(0, 300) }).eq("id", reg.id);
      return json({ erro: (err as Error).message }, 502);
    }
  }

  // Teste pelo painel
  if (e.diag_whats) {
    if (!(await ehAdmin(req))) return json({ erro: "Somente o dono da loja." }, 403);
    const inst = cfg?.zapi_instancia || INSTANCIA_PADRAO, d = String(e.diag_whats).replace(/\D/g, "");
    const out: Record<string, unknown> = {};
    out.numeros = await evo(cfg, "POST", `/chat/whatsappNumbers/${inst}`, { numbers: [d] }).catch((x) => String(x.message));
    for (const jid of [d + "@s.whatsapp.net", d.slice(0, 4) + d.slice(5) + "@s.whatsapp.net"]) {
      const r = await evo(cfg, "POST", `/chat/findMessages/${inst}`, { where: { key: { remoteJid: jid } }, limit: 15 }).catch((x) => String(x.message));
      const lista = (r as any)?.messages?.records ?? (Array.isArray(r) ? r : []);
      out[jid] = Array.isArray(lista) ? lista.slice(0, 15).map((m: any) => ({ quando: m.messageTimestamp, deMim: m.key?.fromMe, jid: m.key?.remoteJid, alt: m.key?.remoteJidAlt,
        texto: String(m.message?.conversation ?? m.message?.extendedTextMessage?.text ?? "").slice(0, 70) })) : r;
    }
    return json(out);
  }

  if (e.teste) {
    if (!(await ehAdmin(req))) return json({ erro: "Somente o dono da loja." }, 403);
    try { await enviar(cfg, e.telefone, e.texto || `✅ Teste do WhatsApp automático da ${loja?.nome}. Está funcionando!`); return json({ ok: true }); }
    catch (err) { return json({ erro: (err as Error).message }, 502); }
  }

  // Avaliação nova → WhatsApp do dono (gatilho do banco) ou teste pelo painel
  if (e.avaliacao_id || e.teste_avaliacao) {
    if (e.teste_avaliacao) { if (!(await ehAdmin(req))) return json({ erro: "Somente o dono da loja." }, 403); }
    else if (!cfg || e.segredo !== cfg.segredo) return json({ erro: "não autorizado" }, 401);
    const destino = String(cfg?.whatsapp_avaliacoes || "").replace(/\D/g, "");
    if (destino.length < 10) return json({ erro: "Cadastre o número que recebe as avaliações." }, 400);
    let a: any = { nota: 5, comentario: "Teste: é assim que as avaliações vão chegar 😊" }, p: any = { numero: "—", cliente_nome: "Cliente de teste" };
    if (e.avaliacao_id) {
      const r = await db.from("avaliacoes").select("nota,comentario,pedido_id").eq("id", e.avaliacao_id).single();
      if (r.error || !r.data) return json({ ignorado: "avaliação não encontrada" });
      a = r.data;
      p = (await db.from("pedidos").select("numero,cliente_nome,cliente_telefone,tipo,mesa").eq("id", a.pedido_id).single()).data ?? p;
    }
    const estrelas = "⭐".repeat(Math.max(1, Math.min(5, Number(a.nota) || 0)));
    const texto = [`${estrelas} *Nova avaliação — ${a.nota}/5*`, `Pedido *#${p.numero}* · ${p.cliente_nome || ""}${p.cliente_telefone ? " · " + p.cliente_telefone : ""}`,
      a.comentario ? `💬 "${String(a.comentario).slice(0, 500)}"` : "(sem comentário)", Number(a.nota) <= 3 ? "\n⚠️ Vale chamar o cliente para entender o que houve." : ""]
      .filter(Boolean).join("\n");
    try { await enviar(cfg, destino, texto); return json({ ok: true }); }
    catch (err) { return json({ erro: (err as Error).message }, 502); }
  }

  // Chamada do gatilho do banco
  if (!cfg || e.segredo !== cfg.segredo) return json({ erro: "não autorizado" }, 401);
  if (!loja?.whatsapp_auto) return json({ ignorado: "desligado" });
  const { data: p } = await db.from("pedidos").select("*").eq("id", e.pedido_id).single();
  if (!p || !p.cliente_telefone) return json({ ignorado: "sem telefone" });
  if (["ifood", "aiqfome", "keeta", "99food"].includes(p.canal) || p.tipo === "mesa" || p.tipo === "local") return json({ ignorado: "canal" });
  if (p.status !== e.status) return json({ ignorado: "status mudou de novo" });
  if (p.status === "pronto" && p.tipo === "entrega") return json({ ignorado: "pronto (entrega)" });
  const modelo = (loja.mensagens_auto || {})[p.status] ?? PADRAO[p.status];
  if (!modelo || !String(modelo).trim()) return json({ ignorado: "sem mensagem para " + p.status });

  const { data: ent } = p.entregador_id ? await db.from("entregadores").select("nome").eq("id", p.entregador_id).maybeSingle() : { data: null };
  const texto = montar(String(modelo), p, loja, ent);
  // registra antes de enviar: se o gatilho disparar duas vezes, só a primeira passa
  const { data: reg, error: errReg } = await db.from("mensagens_whatsapp")
    .insert({ pedido_id: p.id, status: p.status, telefone: p.cliente_telefone, texto }).select("id").single();
  if (errReg) return json({ ignorado: "já enviada" });
  try {
    await enviar(cfg, p.cliente_telefone, texto);
    await db.from("mensagens_whatsapp").update({ ok: true }).eq("id", reg.id);
    return json({ ok: true });
  } catch (err) {
    await db.from("mensagens_whatsapp").update({ ok: false, erro: (err as Error).message.slice(0, 300) }).eq("id", reg.id);
    return json({ erro: (err as Error).message }, 502);
  }
});
