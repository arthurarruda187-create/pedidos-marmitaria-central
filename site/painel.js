import { sb, SUPABASE_URL, SUPABASE_ANON_KEY, brl, esc, $, NOMES_PAGAMENTO, NOMES_PAG_STATUS, NOMES_STATUS, DIAS,
  foneWhats, foneBonito, textoPedido, precoEfetivo, precoAPartir, CANAIS, APPS_DELIVERY, taxaDoBairro, kmBonito, carregarRuas, buscarRuas, MSG_WHATS_PADRAO, MSG_WHATS_ROTULO , kmLinhaReta, carregarLeaflet, desenharRaios, CORES_FAIXA, CSS_MAPA, taxaPorFaixa, buscarNet, ehErroDeRede, erroClaro, novoId, chamarFuncao, atrasoRelogio } from "./comum.js";
import { ligarBotaoInstalar, manterTelaAcesa, quandoTiverVersaoNova, rodandoComoApp } from "./app.js";

// ======================================================================
// Estado
// ======================================================================
let loja = null;
let abertaAgora = false;
let pedidos = new Map();
let entregadores = [];
let aba = "pedidos";
let somAtivo = false, audio = null;
const C = () => $("#conteudo");
const hoje0 = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
const hora = (iso) => new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
const dataBR = (iso) => new Date(iso).toLocaleDateString("pt-BR");
const imgCss = (url) => url ? `background-image:url('${esc(url).replace(/'/g, "%27")}')` : "";
const num = (v) => Number(v || 0);

// ======================================================================
// Login
// ======================================================================
let logado = false, saindo = false, tentativaIni = 0, tIni = null, iniciando = false;
// Relógio próprio. Com o painel minimizado ou atrás de outra janela (o app do iFood, por exemplo), o Chrome só deixa os relógios da
// página andarem uma vez por minuto: a campainha e a conferência de pedidos atrasavam. O relógio de um "worker" não tem esse limite.
const tarefas = new Map();
let nTarefa = 0, relogio = null, tiques = 0, tiquesAntes = -1;
try {
  relogio = new Worker(URL.createObjectURL(new Blob(["var m={};onmessage=function(e){var d=e.data;if(d.parar){clearInterval(m[d.parar]);delete m[d.parar];return;}var i=(d.rep?setInterval:setTimeout)(function(){postMessage(d.id)},d.ms);if(d.rep)m[d.id]=i;}"], { type: "text/javascript" })));
  relogio.onmessage = (e) => { tiques++; const t = tarefas.get(e.data); if (!t) return; if (!t.rep) tarefas.delete(e.data); t.fn(); };
  relogio.onerror = () => relogioComum();
} catch { relogio = null; }
function relogioComum() { // o relógio próprio não funcionou: volta para o da página
  if (!relogio) return;
  try { relogio.terminate(); } catch { /* já parou */ }
  relogio = null;
  for (const t of tarefas.values()) if (t.rep) t.id = setInterval(t.fn, t.ms);
}
setInterval(() => { if (relogio && tiques === tiquesAntes) relogioComum(); tiquesAntes = tiques; }, 60000);
/** Repete fn a cada ms, mesmo com a janela escondida. Devolve a função que para. */
function aCada(ms, fn) {
  const id = ++nTarefa, t = { fn, ms, rep: true };
  tarefas.set(id, t);
  if (relogio) relogio.postMessage({ id, ms, rep: true }); else t.id = setInterval(fn, ms);
  return () => { tarefas.delete(id); clearInterval(t.id); relogio?.postMessage({ parar: id }); };
}
const dormir = (ms) => new Promise((r) => {
  setTimeout(r, ms);
  if (relogio) { const id = ++nTarefa; tarefas.set(id, { fn: r }); relogio.postMessage({ id, ms }); }
});
// Falta de internet NUNCA derruba o login: espera a conexão voltar e entra sozinho
// (ex.: o PC liga e o painel abre antes do Wi-Fi conectar).
async function iniciar() {
  if (iniciando) return;
  iniciando = true; clearTimeout(tIni);
  const demora = setTimeout(() => { if (!logado && $("#telaLogin").classList.contains("oculto")) { abriu(); $("#esperaTxt").textContent = "Falando com o sistema…"; $("#telaEspera").classList.remove("oculto"); } }, 2500);
  try {
    const { data, error } = await sb.auth.getSession();
    const session = data?.session;
    if (error && ehErroDeRede(error)) return esperarInternet();
    if (!session) return mostrarLogin();
    const { data: admin, error: eAdm } = await sb.rpc("is_admin");
    if (eAdm) return esperarInternet(); // login vencido já foi renovado sozinho (comum.js); aqui é internet ou servidor
    if (!admin) { saindo = true; await sb.auth.signOut({ scope: "local" }); saindo = false; return mostrarLogin("Este usuário não é administrador da loja."); }
    if (!(await carregarLoja())) return esperarInternet();
    await carregarEntregadores();
    tentativaIni = 0; logado = true; ultimoContato = Date.now();
    abriu();
    $("#emailLogado").textContent = session.user?.email || "";
    $("#telaEspera")?.classList.add("oculto");
    $("#telaLogin").classList.add("oculto");
    $("#app").classList.remove("oculto");
    $("#linkCardapio").href = enderecoSite();
    ligarBotaoInstalar($("#btnInstalar"), "o Painel da Loja");
    await carregarPedidos();
    assinarTempoReal();
    irPara(location.hash.slice(1) || "pedidos");
    retomarSom();
    navigator.storage?.persist?.().catch(() => {}); // pede ao navegador para não limpar o login e a configuração da impressora
    lembrarImpressao(); mostrarEsperaImp();
    let motivo = ""; try { motivo = sessionStorage.getItem("reabriuPor") || ""; sessionStorage.removeItem("reabriuPor"); } catch {}
    if (motivo) registrarErro("reabriu sozinho", new Error(`${motivo}; ${fichaDoComputador()}`));
  } catch (e) { registrarErro("abrir o painel", e); esperarInternet(); }
  finally { clearTimeout(demora); iniciando = false; }
}
/** O sistema responde? (consulta mínima, sem login) */
async function servidorResponde() {
  try { return (await buscarNet(`${SUPABASE_URL}/auth/v1/health`, { headers: { apikey: SUPABASE_ANON_KEY }, cache: "no-store" }, 6000)).ok; } catch { return false; }
}
/** Reabre a página, no máximo uma vez a cada 3 minutos: NUNCA pode ficar recarregando em círculo. Devolve false se não reabriu. */
function reabrir(motivo) {
  try {
    const ult = Number(sessionStorage.getItem("reabriu")) || 0;
    if (Math.abs(Date.now() - ult) < 180000) return false;
    sessionStorage.setItem("reabriu", String(Date.now())); sessionStorage.setItem("reabriuPor", motivo);
  } catch { return false; } // sem como lembrar: melhor não recarregar
  location.reload();
  return true;
}
// Depois de uma falha, a biblioteca de login fica um tempo sem tentar de novo: quando o sistema responde, reabre a página limpa UMA vez; depois disso, tenta sem recarregar
async function tentarDeNovo() {
  clearTimeout(tIni);
  if (iniciando) return;
  if ((await servidorResponde()) && reabrir("entrada")) return;
  iniciar();
}
// avisa a página que o programa carregou (senão ela mostra "O painel não abriu" com o botão Reparar)
function abriu() { window.__abriu = true; const n = $("#naoAbriu"); if (n) n.style.display = "none"; }
function esperarInternet() {
  abriu();
  tentativaIni++;
  const seg = Math.min(15, 2 + tentativaIni * 2);
  $("#telaLogin").classList.add("oculto"); $("#app").classList.add("oculto");
  $("#telaEspera").classList.remove("oculto");
  $("#esperaTxt").textContent = navigator.onLine === false ? "Este aparelho está sem internet. Assim que ela voltar, o painel abre sozinho." : `Não consegui falar com o sistema. Tentando de novo em ${seg} s… (tentativa ${tentativaIni})`;
  clearTimeout(tIni); tIni = setTimeout(tentarDeNovo, seg * 1000);
}
$("#esperaJa").onclick = () => tentarDeNovo();
addEventListener("online", () => { if (!logado && !$("#telaEspera").classList.contains("oculto")) tentarDeNovo(); });
function mostrarLogin(msg = "") {
  abriu();
  logado = false; [...alertas.keys()].forEach((k) => alerta(k, null));
  $("#telaEspera")?.classList.add("oculto");
  $("#app").classList.add("oculto");
  $("#telaLogin").classList.remove("oculto");
  $("#lErro").textContent = msg;
}
// o login caiu no meio do dia (senha trocada, sessão encerrada): avisa alto em vez de ficar com a tela parada sem pedidos
sb.auth.onAuthStateChange((ev) => {
  if (ev !== "SIGNED_OUT" || !logado || saindo) return;
  setTimeout(() => { mostrarLogin("O login deste aparelho foi encerrado. Entre de novo para continuar recebendo os pedidos."); bip(); setTimeout(bip, 1500); }, 0);
});
$("#lEntrar").onclick = async () => {
  const b = $("#lEntrar"), email = $("#lEmail").value.replace(/\s/g, "").toLowerCase(), senha = $("#lSenha").value;
  $("#lErro").textContent = "";
  if (!email || !senha) return $("#lErro").textContent = "Preencha o e-mail e a senha.";
  b.disabled = true; b.textContent = "Entrando…";
  try {
    const { error } = await sb.auth.signInWithPassword({ email, password: senha });
    if (!error) return void iniciar();
    $("#lErro").textContent = ehErroDeRede(error) || error.status >= 500 ? "Não consegui falar com o sistema. Confira a internet e tente de novo — a senha pode estar certa."
      : error.status === 429 ? "Muitas tentativas seguidas. Espere 1 minuto e tente de novo."
      : error.code === "email_not_confirmed" ? "Este e-mail ainda não foi confirmado."
      : `E-mail ou senha não conferem. Você digitou: ${email} — confira letra por letra e toque em "Mostrar senha".`;
  } catch (e) { $("#lErro").textContent = erroClaro(e); }
  finally { b.disabled = false; b.textContent = "Entrar"; }
};
$("#lVer").onchange = () => { $("#lSenha").type = $("#lVer").checked ? "text" : "password"; };
$("#lSenha").onkeydown = (e) => { if (e.key === "Enter") $("#lEntrar").click(); };
// "local" = sai só deste aparelho (sem isso, sair no celular derrubava o login do computador da loja também)
$("#sair").onclick = async () => { saindo = true; await sb.auth.signOut({ scope: "local" }).catch(() => {}); location.reload(); };
$("#trocarSenha").onclick = async () => {
  const r = await formulario({ titulo: "Trocar senha", texto: "Escolha uma senha nova para entrar no painel (mínimo 8 caracteres).",
    campos: [{ nome: "nova", rotulo: "Senha nova", tipo: "password" }, { nome: "repetir", rotulo: "Repita a senha nova", tipo: "password" }], botao: "Trocar senha" });
  if (!r) return;
  if (r.nova.length < 8) return aviso("A senha precisa ter pelo menos 8 caracteres.", "erro");
  if (r.nova !== r.repetir) return aviso("As duas senhas não são iguais.", "erro");
  const { error } = await sb.auth.updateUser({ password: r.nova });
  if (error) return aviso(/same|different/i.test(error.message) ? "A senha nova precisa ser diferente da atual." : "Não trocou: " + error.message, "erro");
  aviso("Senha trocada! Use a nova da próxima vez que entrar.", "ok");
};

// ======================================================================
// Navegação
// ======================================================================
const ABAS = { pedidos: telaPedidos, pdv: telaPdv, financeiro: telaFinanceiro, clientes: telaClientes, entregadores: telaEntregadores,
  cardapio: telaCardapio, cupons: telaCupons, entrega: telaEntrega, loja: telaLoja, avaliacoes: telaAvaliacoes, mesas: telaMesas, whatsapp: telaWhatsapp, vendidos: telaMaisVendidos, apps: telaApps, historico: telaHistorico, fiado: telaFiado, caixa: telaFechamento };
function irPara(nome) {
  if (!ABAS[nome]) nome = "pedidos";
  aba = nome;
  history.replaceState(null, "", "#" + nome);
  document.querySelectorAll("#menu button").forEach((b) => b.classList.toggle("ativa", b.dataset.aba === nome));
  $("#lateral").classList.remove("aberta");
  ABAS[nome]();
}
document.querySelectorAll("#menu button").forEach((b) => b.onclick = () => irPara(b.dataset.aba));
// pesquisa de pedidos no menu lateral: funciona de qualquer tela (leva para Pedidos já filtrado)
{
  const mb = $("#mBusca"); let tM;
  mb.oninput = () => { clearTimeout(tM); tM = setTimeout(() => {
    buscaPed = mb.value.trim();
    if (aba !== "pedidos") irPara("pedidos"); else telaPedidos();
    if (matchMedia("(min-width: 900px)").matches) mb.focus();
  }, 250); };
  mb.onkeydown = (e) => {
    if (e.key === "Escape") { mb.value = ""; buscaPed = ""; if (aba === "pedidos") telaPedidos(); }
    if (e.key === "Enter") { $("#lateral").classList.remove("aberta"); if (aba !== "pedidos") irPara("pedidos"); }
  };
}
// endereço público do site (links do cardápio, WhatsApp, avaliação, QR das mesas): sempre o domínio da loja
const enderecoSite = () => /github\.io$/.test(location.hostname) ? "https://marmitariacentral.com.br/" : new URL("./", location.href).href;
const botaoMenu = () => `<button class="btn sec menu-movel" onclick="document.getElementById('lateral').classList.add('aberta')">☰</button>`;
document.addEventListener("click", (e) => { const l = $("#lateral"); if (l.classList.contains("aberta") && !l.contains(e.target) && !e.target.closest(".menu-movel")) l.classList.remove("aberta"); });

function abrirModal(html, largura = 640) {
  const f = document.createElement("div");
  f.className = "fundo-modal";
  f.innerHTML = `<div class="modal" style="max-width:${largura}px"><button class="fechar" aria-label="Fechar">×</button>${html}</div>`;
  f.addEventListener("click", (e) => { if (e.target.closest(".fechar")) f.remove(); });
  $("#modais").appendChild(f);
  return f;
}


// ----------------------------------------------------------------------
// Popups do painel (substituem as janelas padrão do navegador)
// ----------------------------------------------------------------------
/** Formulário em popup. Resolve com {campo: valor} ou null se cancelar. */
function formulario({ titulo, texto = "", campos = [], botao = "Salvar", perigo = false, sugestoes = null, cancelar = "Cancelar" }) {
  return new Promise((resolver) => {
    const f = document.createElement("div");
    f.className = "fundo-modal";
    f.innerHTML = `<form class="modal popup" style="max-width:440px" novalidate>
      <h2 style="margin:0 0 .3rem">${titulo}</h2>
      ${texto ? `<p class="muted" style="margin:0 0 .4rem">${texto}</p>` : ""}
      ${campos.map((c, i) => `<label class="rot">${esc(c.rotulo)}${c.opcional ? ` <span class="muted">(opcional)</span>` : ""}</label>
        ${c.tipo === "textarea" ? `<textarea class="campo" name="${c.nome}" rows="3" placeholder="${esc(c.placeholder || "")}">${esc(c.valor ?? "")}</textarea>`
          : c.tipo === "select" ? `<select class="campo" name="${c.nome}">${(c.opcoes || []).map(([v, t]) => `<option value="${esc(v)}" ${String(c.valor ?? "") === String(v) ? "selected" : ""}>${esc(t)}</option>`).join("")}</select>`
          : `<div style="position:relative">${c.prefixo ? `<span style="position:absolute;left:.75rem;top:50%;transform:translateY(-50%);color:var(--suave)">${c.prefixo}</span>` : ""}
             <input class="campo" name="${c.nome}" type="${c.tipo === "number" ? "text" : c.tipo || "text"}" ${c.tipo === "number" ? 'inputmode="decimal" autocomplete="off"' : ""}
               value="${esc(c.valor ?? "")}" placeholder="${esc(c.placeholder || "")}" ${c.prefixo ? 'style="padding-left:2.3rem"' : ""} ${i === 0 ? "autofocus" : ""}></div>`}
        ${c.sugestoes ? `<div class="chips" style="margin:.35rem 0 0">${c.sugestoes.map((t) => `<button type="button" data-sug-campo="${c.nome}" data-v="${esc(t)}">${esc(t)}</button>`).join("")}</div>` : ""}
        ${c.dica ? `<small class="muted">${esc(c.dica)}</small>` : ""}`).join("")}
      ${sugestoes ? `<div class="chips" style="margin:.6rem 0 0">${sugestoes.map((t) => `<button type="button" data-sug="${esc(t)}">${esc(t)}</button>`).join("")}</div>` : ""}
      <div class="erro" data-erro></div>
      <div style="display:flex;gap:.6rem;justify-content:flex-end;margin-top:.4rem">
        <button type="button" class="btn sec" data-cancelar>${cancelar}</button>
        <button type="submit" class="btn ${perigo ? "perigo-cheio" : ""}">${botao}</button>
      </div></form>`;
    const form = f.querySelector("form");
    const fechar = (v) => { f.remove(); document.removeEventListener("keydown", esc_); resolver(v); };
    const esc_ = (e) => { if (e.key === "Escape") fechar(null); };
    document.addEventListener("keydown", esc_);
    f.addEventListener("mousedown", (e) => { if (e.target === f) fechar(null); });
    form.querySelector("[data-cancelar]").onclick = () => fechar(null);
    form.querySelectorAll("[data-sug-campo]").forEach((b) => b.onclick = () => { form.elements[b.dataset.sugCampo].value = b.dataset.v; });
    form.querySelectorAll("[data-sug]").forEach((b) => b.onclick = () => { const t = form.querySelector("textarea,input"); t.value = b.dataset.sug; t.focus(); });
    form.onsubmit = (e) => {
      e.preventDefault();
      const dados = {};
      for (const c of campos) {
        const el = form.elements[c.nome];
        let v = el.value.trim();
        if (c.tipo === "number") v = v === "" ? null : Number(v.replace(/\s|R\$/g, "").replace(/\.(?=\d{3}(,|$))/g, "").replace(",", "."));
        if (!c.opcional && c.tipo !== "select" && (v === "" || v == null || (c.tipo === "number" && !(v >= 0)))) {
          form.querySelector("[data-erro]").textContent = `Preencha: ${c.rotulo}`; el.focus(); return;
        }
        dados[c.nome] = v;
      }
      fechar(dados);
    };
    $("#modais").appendChild(f);
    setTimeout(() => form.querySelector("input,textarea")?.focus(), 30);
  });
}

/** Confirmação em popup. Resolve true/false. */
function confirmar(titulo, texto = "", { botao = "Confirmar", perigo = false, cancelar = "Cancelar" } = {}) {
  return new Promise((resolver) => {
    const f = document.createElement("div");
    f.className = "fundo-modal";
    f.innerHTML = `<div class="modal popup" style="max-width:420px">
      <h2 style="margin:0 0 .4rem">${titulo}</h2>${texto ? `<p class="muted" style="margin:0">${texto}</p>` : ""}
      <div style="display:flex;gap:.6rem;justify-content:flex-end;margin-top:1.2rem">
        <button class="btn sec" data-nao>${cancelar}</button><button class="btn ${perigo ? "perigo-cheio" : ""}" data-sim>${botao}</button></div></div>`;
    const fechar = (v) => { f.remove(); document.removeEventListener("keydown", tecla); resolver(v); };
    const tecla = (e) => { if (e.key === "Escape") fechar(false); if (e.key === "Enter") fechar(true); };
    document.addEventListener("keydown", tecla);
    f.addEventListener("mousedown", (e) => { if (e.target === f) fechar(false); });
    f.querySelector("[data-nao]").onclick = () => fechar(false);
    f.querySelector("[data-sim]").onclick = () => fechar(true);
    $("#modais").appendChild(f);
    f.querySelector("[data-sim]").focus();
  });
}

/** Aviso rápido no canto da tela. tipo: "ok" | "erro" | "info" */
function aviso(msg, tipo = "info") {
  let caixa = $("#avisos");
  if (!caixa) { caixa = document.createElement("div"); caixa.id = "avisos"; document.body.appendChild(caixa); }
  const t = document.createElement("div");
  t.className = "toast " + tipo;
  t.innerHTML = `<span>${tipo === "ok" ? "✓" : tipo === "erro" ? "⚠" : "ℹ"}</span><div>${esc(msg)}</div>`;
  caixa.appendChild(t);
  setTimeout(() => { t.classList.add("saindo"); setTimeout(() => t.remove(), 300); }, tipo === "erro" ? 6000 : 3000);
}

// busca paginada (o Supabase devolve no máximo 1000 linhas por vez)
async function buscarTodos(montar) {
  const tudo = [];
  for (let de = 0; ; de += 1000) {
    const { data, error } = await montar().range(de, de + 999);
    if (error) throw error;
    tudo.push(...data);
    if (data.length < 1000) break;
  }
  return tudo;
}

// ======================================================================
// Loja aberta / som
// ======================================================================
async function carregarLoja() {
  const [{ data }, { data: ab, error: eAb }] = await Promise.all([sb.from("loja").select("*").eq("id", 1).single(), sb.rpc("loja_aberta_agora")]);
  if (!data) return false; // sem internet: continua com os dados que já tem (antes isso apagava a loja da memória e parava tudo)
  loja = data; if (!eAb) abertaAgora = !!ab;
  $("#mNome").textContent = loja.nome;
  $("#mLogo").style.cssText = imgCss(loja.logo_url);
  $("#mLogo").textContent = loja.logo_url ? "" : (loja.nome || "?")[0];
  document.documentElement.style.setProperty("--cor", loja.cor || "#e4002b");
  const ch = $("#chaveAberta");
  ch.classList.toggle("on", abertaAgora);
  ch.querySelector("span").textContent = abertaAgora ? "Loja aberta" : "Loja fechada";
  ch.querySelector("small").textContent = !loja.aberta ? "pausada manualmente" : loja.horario_automatico ? "horário automático" : "clique para fechar";
  return true;
}
$("#chaveAberta").onclick = async () => {
  const nova = !loja.aberta;
  if (!nova && !(await confirmar("Pausar a loja?", "O cardápio vai parar de aceitar pedidos até você reabrir.", { botao: "Pausar loja", perigo: true }))) return;
  const { error } = await sb.from("loja").update({ aberta: nova }).eq("id", 1);
  if (error) return aviso("Não foi possível alterar: " + error.message, "erro");
  await carregarLoja();
  aviso(nova ? "Loja reaberta" : "Loja pausada", "ok");
};
setInterval(() => { if (logado) carregarLoja().catch(() => {}); }, 60000);

function bip() {
  if (!somAtivo) return;
  audio ??= new AudioContext();
  if (audio.state !== "running") audio.resume().catch(() => {});
  const t = audio.currentTime;
  for (const [i, f] of [[0, 880], [0.18, 1175], [0.36, 880], [0.54, 1175]]) {
    const o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = f; o.type = "square";
    g.gain.setValueAtTime(0.0001, t + i); g.gain.exponentialRampToValueAtTime(0.25, t + i + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + i + 0.16);
    o.connect(g).connect(audio.destination); o.start(t + i); o.stop(t + i + 0.17);
  }
}
function ligarSom(v) {
  somAtivo = v;
  if (somAtivo) { audio ??= new AudioContext(); audio.resume(); bip(); }
  try { localStorage.setItem("som", v ? "1" : "0"); } catch {}
  manterTelaAcesa(somAtivo); // com a campainha ligada, a tela do celular/tablet não apaga
  const ch = $("#chaveSom");
  ch.classList.toggle("on", somAtivo);
  ch.querySelector("span").textContent = somAtivo ? "Som ligado" : "Som desligado";
  ch.querySelector("small").textContent = somAtivo ? "campainha · tela sempre acesa" : "clique para ligar";
  if (aba === "pedidos") telaPedidos();
}
$("#chaveSom").onclick = () => ligarSom(!somAtivo);
// a campainha volta ligada sozinha quando o painel reabre; se o navegador exigir um toque, o primeiro clique libera
function retomarSom() {
  let v = null; try { v = localStorage.getItem("som"); } catch {}
  if (v !== "1" || somAtivo) return;
  ligarSom(true);
  const solta = () => { audio?.resume().catch(() => {}); if (aba === "pedidos") setTimeout(telaPedidos, 200); };
  setTimeout(() => { if (audio?.state === "running") return; addEventListener("pointerdown", solta, { once: true }); addEventListener("keydown", solta, { once: true }); if (aba === "pedidos") telaPedidos(); }, 600);
}
aCada(4000, () => {
  if (!logado) return;
  const novos = [...pedidos.values()].filter((p) => p.status === "novo" && !agendadoLonge(p)).length;
  if (novos) bip();
  document.title = tituloPreso || (novos ? `(${novos}) NOVO PEDIDO` : "Painel da loja");
  const c = $("#contNovos"); c.textContent = novos; c.classList.toggle("oculto", !novos);
});

// ======================================================================
// Pedidos (tempo real)
// ======================================================================
let ultimaCarga = null; // maior atualizado_em já recebido (para buscar só o que mudou)
const guardar = (p) => { const ant = pedidos.get(p.id); pedidos.set(p.id, p); if (!ultimaCarga || p.atualizado_em > ultimaCarga) ultimaCarga = p.atualizado_em; return !ant || ant.atualizado_em !== p.atualizado_em; };
async function carregarPedidos() {
  if (!logado) return;
  const [a, h] = await Promise.all([
    sb.from("pedidos").select("*").in("status", ["aguardando_pagamento", "novo", "preparo", "pronto", "saiu"]).order("criado_em").limit(500),
    sb.from("pedidos").select("*").gte("criado_em", hoje0().toISOString()).order("criado_em").limit(1000),
  ]);
  if (a.error || h.error || !logado) return; // sem internet: mantém o que já está na tela
  if (!a.data.length && !h.data.length && pedidos.size && !(await sb.auth.getSession()).data?.session) return; // login caiu: não apaga a tela
  marcarContato();
  pedidos = new Map(); ultimaCompleta = Date.now();
  for (const p of [...a.data, ...h.data]) guardar(p);
  if (aba === "pedidos") telaPedidos();
  autoImprimir();
}
let conexao = "", ultimaCompleta = 0;
let colMovel = null, colMovelVisto = 0; // aba de coluna escolhida no celular
let canal = null, tCanal = null, falhasCanal = 0, vigiando = false;
function ligarCanal() {
  clearTimeout(tCanal);
  const velho = canal; canal = null;
  if (velho) sb.removeChannel(velho).catch(() => {});
  const meu = sb.channel("pedidos-" + novoId().slice(0, 8));
  canal = meu;
  meu
    .on("postgres_changes", { event: "*", schema: "public", table: "pedidos" }, (msg) => {
      if (msg.eventType === "DELETE") pedidos.delete(msg.old.id);
      else if (!msg.new?.id || msg.errors?.length) return void conferirMudancas(); // aviso incompleto (pedido muito grande): busca por fora
      else { const ant = pedidos.get(msg.new.id); if (ant && ant.atualizado_em > msg.new.atualizado_em) return; guardar(msg.new); }
      marcarContato();
      if (aba === "pedidos") telaPedidos();
      autoImprimir();
    })
    .subscribe((st) => {
      if (canal !== meu) return; // aviso de um canal antigo
      conexao = st;
      if (st === "SUBSCRIBED") { falhasCanal = 0; clearTimeout(tCanal); carregarPedidos(); return; }
      if (aba === "pedidos") telaPedidos();
      // caiu: refaz a ligação sozinho (5 s, 10 s, 20 s… até 1 min)
      clearTimeout(tCanal); tCanal = setTimeout(() => { if (logado) ligarCanal(); }, Math.min(60000, 5000 * 2 ** falhasCanal++));
    });
}
let conferindo = false;
async function conferirMudancas() {
  if (!logado || conferindo) return;
  conferindo = true;
  try {
    if (!ultimaCarga || Date.now() - ultimaCompleta > 30 * 60000) return await carregarPedidos();
    // volta 30 s para trás: pedido gravado ao mesmo tempo que outro não escapa
    const desde = new Date(new Date(ultimaCarga).getTime() - 30000).toISOString();
    const { data, error } = await sb.from("pedidos").select("*").gte("atualizado_em", desde).order("atualizado_em").limit(200);
    if (error) return;
    if (!data.length && !(await sb.auth.getSession()).data?.session) return; // sem login válido o banco responde "vazio": não conta como conexão boa
    marcarContato();
    if (data.map(guardar).some(Boolean) && aba === "pedidos") telaPedidos();
    autoImprimir();
  } finally { conferindo = false; }
}
function assinarTempoReal() {
  ligarCanal();
  if (vigiando) return; // entrou de novo na mesma janela: os relógios abaixo já estão rodando
  vigiando = true;
  document.addEventListener("visibilitychange", () => { if (!document.hidden) conferirMudancas(); });
  addEventListener("online", () => { conferirMudancas(); if (conexao !== "SUBSCRIBED") ligarCanal(); });
  // rede de segurança a cada 20 s: só os pedidos que mudaram (economiza a franquia de dados do Supabase)
  aCada(20000, conferirMudancas);
  aCada(5000, vigiarConexao);
  setTimeout(vigiarSistema, 20000); aCada(3 * 60000, vigiarSistema);
}

// ----------------------------------------------------------------------
// Vigia: avisa na tela quando alguma peça para (internet, apps, WhatsApp, impressão)
// ----------------------------------------------------------------------
let ultimoContato = Date.now(), ultimoBipQueda = 0;
function marcarContato() { ultimoContato = Date.now(); alerta("internet", null); }
const alertas = new Map();
/** Faixa fixa no topo. html = null tira o aviso. */
function alerta(chave, html, tipo = "erro") {
  if (html == null ? !alertas.delete(chave) : alertas.get(chave)?.html === html) return;
  if (html != null) alertas.set(chave, { html, tipo });
  const cx = $("#faixaAlertas"); if (!cx) return;
  cx.innerHTML = [...alertas].map(([k, a]) => `<div class="faixa-alerta ${a.tipo}" data-alerta="${k}"><span>${a.html}</span></div>`).join("");
}
// Tela congelada (janela de impressão, computador sobrecarregado ou dormindo): mede e, ao voltar, dá um tempo para se atualizar antes de avisar ou reabrir
let ultimaVolta = Date.now(), visivelAntes = true, fimImpLenta = 0;
function medirTravada() {
  const agora = Date.now(), parado = agora - ultimaVolta, visivel = !document.hidden;
  // com a janela escondida o navegador já espaça os relógios para 1 min: aí só conta como travada acima disso
  if (parado > 75000 || (parado > 30000 && visivel && visivelAntes)) {
    ultimoContato = Math.max(ultimoContato, agora - 40000);
    if (visivel && visivelAntes && agora - fimImpLenta > 8000) registrarErro("tela congelada", new Error(`tela parada por ${Math.round(parado / 1000)} s; ${fichaDoComputador()}`));
    conferirMudancas();
  }
  ultimaVolta = agora; visivelAntes = visivel;
}
function vigiarConexao() {
  medirTravada();
  if (!logado) return;
  const seg = (Date.now() - ultimoContato) / 1000;
  if (seg < 65) return;
  const min = Math.max(1, Math.floor(seg / 60));
  alerta("internet", `📡 <b>Sem conexão há ${min} min.</b> Pedidos novos não vão aparecer nem imprimir até a internet voltar. Confira o Wi-Fi/cabo — o painel volta sozinho.`);
  if (seg > 120 && Date.now() - ultimoBipQueda > 60000) { ultimoBipQueda = Date.now(); bip(); }
  // o sistema responde mas este painel não consegue se atualizar há 3 min: reabre sozinho
  if (seg > 180 && Date.now() - ultimaCura > 60000 && !pdv.itens.length && !$(".fundo-modal")) {
    ultimaCura = Date.now();
    servidorResponde().then((sim) => { if (sim && Date.now() - ultimoContato > 180000) reabrir("sem contato"); });
  }
}
let ultimaCura = 0;
let sincPedida = 0;
// quantos painéis estão abertos neste computador (cada um segura uma "senha" enquanto existe)
navigator.locks?.request("painel-aberto", { mode: "shared" }, () => new Promise(() => {})).catch(() => {});
async function vigiarComputador() {
  const at = atrasoRelogio(), min = Math.round(Math.abs(at || 0) / 60000);
  alerta("relogio", at != null && Math.abs(at) > 90000 ? `🕒 O relógio deste computador está <b>${min} min ${at > 0 ? "atrasado" : "adiantado"}</b>. Clique com o botão direito no relógio do Windows → <b>Ajustar data e hora</b> → <b>Sincronizar agora</b>.` : null, "aviso");
  const n = ((await navigator.locks?.query?.())?.held || []).filter((l) => l.name === "painel-aberto").length;
  alerta("dois", n > 1 ? `🪟 Há <b>${n} painéis abertos</b> neste computador. Deixe só um e feche os outros no X: assim o computador fica mais leve.` : null, "aviso");
  return n;
}
async function vigiarSistema() {
  if (logado) { vigiarComputador().catch(() => {}); anotarComputador(); }
  if (!logado || Date.now() - ultimoContato > 60000) return; // sem internet: o outro aviso já cobre
  try {
    const { data: apps, error } = await sb.from("integracoes").select("plataforma,ativo,ultimo_sync,ultimo_erro").eq("ativo", true);
    if (!error) {
      const parados = (apps || []).filter((a) => a.ultimo_sync && Date.now() - new Date(a.ultimo_sync) > 5 * 60000);
      const nomes = parados.map((a) => CANAIS[a.plataforma]?.nome || a.plataforma).join(", ");
      alerta("apps", parados.length ? `📲 <b>${esc(nomes)}</b> sem resposta desde ${hora(parados.map((a) => a.ultimo_sync).sort()[0])}. Fique com o app da loja aberto até normalizar. <a href="#apps">Ver detalhes</a>` : null);
      // o agendador do banco parou para todos: o próprio painel pede a busca de pedidos
      if (apps?.length && parados.length === apps.length && Date.now() - sincPedida > 60000) { sincPedida = Date.now(); chamarIntegracao({ acao: "sincronizar" }).catch(() => {}); }
    }
    if (loja?.whatsapp_auto) {
      const { data: ms } = await sb.from("mensagens_whatsapp").select("ok,erro,criado_em").gte("criado_em", new Date(Date.now() - 2 * 3600000).toISOString()).order("criado_em", { ascending: false }).limit(4);
      const ruins = (ms || []).filter((m) => m.ok === false && !/não tem WhatsApp/i.test(m.erro || ""));
      alerta("whats", ms?.length >= 3 && ruins.length === ms.length ? `💬 <b>O WhatsApp automático não está enviando.</b> Confira se o PC do WhatsApp está ligado. <a href="#whatsapp">Ver detalhes</a>` : null, "aviso");
    }
  } catch { /* tenta de novo na próxima */ }
}
const chamarIntegracao = (corpo) => chamarFuncao("integracoes", corpo, 60000);

// Dados do computador que explicam lentidão: memória, processador, impressora e relógio. Nada de cliente.
let cpu = "?";
try { new PressureObserver((r) => { cpu = r[r.length - 1].state; }).observe("cpu", { sampleInterval: 10000 }).catch(() => {}); } catch { /* navegador antigo */ }
const fichaDoComputador = () => `memória ${navigator.deviceMemory || "?"} GB, ${navigator.hardwareConcurrency || "?"} núcleos, processador ${cpu}, atalho ${rodandoComoApp() ? "sim" : "não"}, imprime ${imprimeDireto() ? "direto" : "com janela"} [${temposImp().map(([ms, a]) => ms + (a ? "a" : "")).join(" ")}] ms, relógio ${Math.round((atrasoRelogio() || 0) / 1000)} s`;
let versaoApp = "";
globalThis.caches?.keys().then((k) => { versaoApp = k.filter((x) => x.startsWith("app-")).join("+"); }).catch(() => {});
function anotarComputador() { // no computador da loja: uma vez ao abrir no dia e outra depois de algumas impressões
  if (!logado || !/Windows/.test(navigator.userAgent)) return;
  const dia = new Date().toDateString(), etapa = temposImp().length >= 5 ? 2 : 1, f = guardado("fichaDia", {});
  if (f.dia === dia && f.etapa >= etapa) return;
  gravar("fichaDia", { dia, etapa });
  registrarErro("computador", new Error(`${versaoApp} ${fichaDoComputador()}, tela ${screen.width}x${screen.height}, impressão automática ${impAuto() || "desligada"}`));
}
// Erros da tela ficam gravados no banco (sem dados de cliente) para achar a causa depois
const errosVistos = new Map();
function registrarErro(onde, e) {
  try {
    const msg = String(e?.stack || e?.message || e).slice(0, 900), k = onde + msg.slice(0, 120);
    if (!logado || ehErroDeRede(e) || Date.now() - (errosVistos.get(k) || 0) < 600000) return;
    errosVistos.set(k, Date.now());
    sb.from("erros_app").insert({ onde: String(onde).slice(0, 100), mensagem: msg, aparelho: navigator.userAgent.slice(0, 200) }).then(() => {}, () => {});
  } catch { /* nunca atrapalha */ }
}
addEventListener("error", (e) => { if (e.error) registrarErro("tela", e.error); });
addEventListener("unhandledrejection", (e) => registrarErro("tela", e.reason));

// Versão nova instalada: troca sozinho quando ninguém está usando (sem pedido sendo lançado, sem janela aberta, sem impressão na fila)
let ultimoToque = Date.now();
for (const ev of ["pointerdown", "keydown"]) addEventListener(ev, () => { ultimoToque = Date.now(); }, true);
quandoTiverVersaoNova(() => {
  const parar = aCada(5000, () => {
    const ocupado = $(".fundo-modal") || imprimindo || naFilaImp || (filaImp.length && !impSuspensa()) || pdv.itens.length || pdv.editando || ["cardapio", "loja", "entrega", "whatsapp", "apps", "cupons"].includes(aba)
      || Date.now() - ultimoToque < 45000 || (logado && Date.now() - ultimoContato > 30000);
    if (!ocupado) { parar(); location.reload(); }
  });
});

async function carregarEntregadores() {
  const { data } = await sb.from("entregadores").select("*").order("nome");
  entregadores = data || [];
}

const lojaUltimaFaixa = () => { const fx = [...(loja.faixas_km || [])].sort((a, b) => a.ate - b.ate); return fx.length ? num(fx[fx.length - 1].taxa) : num(loja.taxa_entrega); };

// tipo do pedido para mostrar
const rotuloTipo = (p) => p.tipo === "entrega" ? "🛵 Entrega" : p.tipo === "mesa" ? "🍽️ Mesa " + esc(p.mesa || "") : p.tipo === "local" ? "🍽️ Comer no local" : "🏪 Retirada";
// pedido lançado na loja (balcão, telefone ou app digitado à mão) e não cancelado: pode editar
const podeEditar = (p) => !!p && !p.api_pedido_id && !["cardapio", "mesa"].includes(p.canal || "cardapio") && p.status !== "cancelado" && p.status !== "aguardando_pagamento";

// ----- Pix (QR Code "copia e cola" no padrão do Banco Central, com o valor do pedido) -----
function pixCrc(t) {
  let c = 0xffff;
  for (let i = 0; i < t.length; i++) { c ^= t.charCodeAt(i) << 8; for (let k = 0; k < 8; k++) c = c & 0x8000 ? (c << 1) ^ 0x1021 : c << 1; c &= 0xffff; }
  return c.toString(16).toUpperCase().padStart(4, "0");
}
function cpfValido(d) {
  if (!/^\d{11}$/.test(d) || /^(\d)\1+$/.test(d)) return false;
  const dv = (n) => { let s = 0; for (let i = 0; i < n; i++) s += Number(d[i]) * (n + 1 - i); const r = (s * 10) % 11; return r === 10 ? 0 : r; };
  return dv(9) === Number(d[9]) && dv(10) === Number(d[10]);
}
function chavePixNormal(ch) {
  const c = String(ch || "").trim();
  if (!c) return "";
  if (c.includes("@")) return c.toLowerCase();
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(c)) return c.toLowerCase();
  if (c.startsWith("+")) return "+" + c.replace(/\D/g, "");
  const d = c.replace(/\D/g, "");
  if (d.length === 14) return d; // CNPJ
  if (d.length === 11 && cpfValido(d)) return d; // CPF
  if (d.length === 10 || d.length === 11) return "+55" + d; // celular
  if (d.length === 12 || d.length === 13) return "+" + d;
  return c;
}
const pixTexto = (t, max) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9 ]/g, "").trim().toUpperCase().slice(0, max);
function pixCopiaCola(p) {
  const chave = chavePixNormal(loja.chave_pix);
  if (!chave) return null;
  const campo = (id, v) => id + String(v.length).padStart(2, "0") + v;
  const conta = campo("00", "br.gov.bcb.pix") + campo("01", chave);
  const txid = ("MC" + p.numero + "D" + new Date(p.criado_em).toISOString().slice(5, 10).replace("-", "")).replace(/[^A-Za-z0-9]/g, "").slice(0, 25);
  const corpo = campo("00", "01") + campo("26", conta) + campo("52", "0000") + campo("53", "986") + campo("54", num(p.total).toFixed(2))
    + campo("58", "BR") + campo("59", pixTexto(loja.nome_pix || loja.nome, 25) || "LOJA") + campo("60", pixTexto(loja.cidade_pix || "Apucarana", 15))
    + campo("62", campo("05", txid || "***")) + "6304";
  return corpo + pixCrc(corpo);
}
// manda o Pix pelo WhatsApp automático (Evolution/Z-API); se não der, abre o WhatsApp com a mensagem pronta
async function enviarPixWhats(p, { silencioso = false } = {}) {
  if (!p.cliente_telefone) { if (!silencioso) aviso("Este pedido não tem o WhatsApp do cliente.", "erro"); return false; }
  try { await chamarWhats({ pix_pedido_id: p.id }); if (!silencioso) aviso(`Pix enviado no WhatsApp de ${p.cliente_nome.split(" ")[0]} ✓`, "ok"); return true; }
  catch (e) {
    if (silencioso) return false;
    const cc = pixCopiaCola(p);
    const msg = `Olá, ${p.cliente_nome.split(" ")[0]}! Pedido #${p.numero} — total *${brl(p.total)}*.\n\nPague com Pix (copia e cola):\n${cc || loja.chave_pix}\n\nDepois é só mandar o comprovante aqui. Obrigado!`;
    aviso("WhatsApp automático não enviou (" + e.message + "). Abrindo o WhatsApp…", "info");
    window.open(`https://wa.me/${foneWhats(p.cliente_telefone)}?text=${encodeURIComponent(msg)}`, "_blank");
    return false;
  }
}
async function mostrarPix(p, { enviar = false } = {}) {
  if (!p) return;
  if (!loja.chave_pix) return aviso("Cadastre a chave Pix da loja em Loja → Pagamentos.", "erro");
  const cc = pixCopiaCola(p);
  const m = abrirModal(`<h2 style="margin:0 0 .2rem">💠 Pix — pedido #${p.numero}</h2>
    <p class="muted" style="margin:0 0 .6rem">${esc(p.cliente_nome)} · <b style="font-size:1.15rem;color:var(--texto)">${brl(p.total)}</b></p>
    <div style="display:flex;justify-content:center"><div id="pixQr" style="width:260px;height:260px;display:grid;place-items:center" class="muted">gerando QR Code…</div></div>
    <p class="muted" style="text-align:center;margin:.3rem 0 .6rem">O cliente aponta a câmera do app do banco. O valor já vem preenchido.</p>
    <label class="rot">Pix copia e cola</label>
    <div style="display:flex;gap:.4rem"><input class="campo" id="pixCc" readonly value="${esc(cc)}" style="font-size:.75rem"><button class="btn sec peq" id="pixCopiar">Copiar</button></div>
    <div id="pixEnvio" class="muted" style="margin-top:.6rem"></div>
    <div style="display:flex;gap:.5rem;flex-wrap:wrap;margin-top:.8rem">
      ${p.cliente_telefone ? `<button class="btn sec" id="pixWhats">📲 Enviar no WhatsApp do cliente</button>` : ""}
      ${p.pagamento_status !== "pago" ? `<button class="btn ok" id="pixPago">✓ Já pagou</button>` : `<span class="badge ok">✓ pago</span>`}
    </div>`, 440);
  carregarQr().then((qrcode) => {
    const q = qrcode(0, "M"); q.addData(cc); q.make();
    const el = $("#pixQr", m); if (el) el.innerHTML = q.createSvgTag({ cellSize: 5, margin: 2, scalable: true });
    const svg = el?.querySelector("svg"); if (svg) { svg.style.width = "260px"; svg.style.height = "260px"; }
  }).catch(() => { const el = $("#pixQr", m); if (el) el.textContent = "Não carregou o QR Code — use o copia e cola."; });
  $("#pixCopiar", m).onclick = async () => { try { await navigator.clipboard.writeText(cc); aviso("Copiado ✓", "ok"); } catch { $("#pixCc", m).select(); document.execCommand("copy"); } };
  const st = $("#pixEnvio", m);
  const mandar = async (auto) => {
    st.textContent = "Enviando no WhatsApp…";
    const ok = await enviarPixWhats(p, { silencioso: auto });
    st.innerHTML = ok ? `✓ Código Pix enviado no WhatsApp de <b>${esc(p.cliente_nome.split(" ")[0])}</b>` : auto ? `Não deu para enviar sozinho (WhatsApp automático desligado ou fora do ar). Use o botão abaixo.` : "";
  };
  $("#pixWhats", m)?.addEventListener("click", () => mandar(false));
  $("#pixPago", m)?.addEventListener("click", async () => { if (await atualizarPedido(p.id, { pagamento_status: "pago" })) { aviso(`#${p.numero} pago ✓`, "ok"); m.remove(); } });
  if (enviar && p.cliente_telefone) mandar(true);
}

// abre o pedido no "Lançar pedido" para corrigir itens, cliente, endereço ou pagamento
async function editarPedido(p) {
  if (!podeEditar(p)) return aviso("Este pedido não pode ser editado (veio do cardápio, da mesa ou de um app integrado, ou foi cancelado).", "erro");
  const cd = await carregarCardapio();
  const sem = (t) => String(t || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
  const faltou = [];
  const itens = (p.itens || []).map((it) => {
    const prod = cd.prods.find((x) => x.id === it.produto_id);
    if (!prod) { faltou.push(it.nome); return null; }
    const adicionais = (it.adicionais || []).map((a) => {
      const o = cd.opcoes.find((x) => sem(x.nome) === sem(a.nome) && cd.grupos.some((g) => g.id === x.grupo_id && g.produto_id === it.produto_id && (!a.grupo || sem(g.nome) === sem(a.grupo))));
      if (!o) { faltou.push(`${it.nome} + ${a.nome}`); return null; }
      return { opcao_id: o.id, quantidade: a.quantidade || 1 };
    }).filter(Boolean);
    return { produto_id: it.produto_id, quantidade: it.quantidade, observacao: it.observacao || "", adicionais };
  }).filter(Boolean);
  const bairro = p.bairro ? cd.bairros.find((b) => sem(b.nome) === sem(p.bairro)) : null;
  pdv.editando = { id: p.id, numero: p.numero, fiado: p.pagamento === "fiado" && !!p.assinatura, total: num(p.total) };
  pdv.itens = itens; pdv.busca = ""; pdv.assinatura = null;
  pdv.origem = APPS_DELIVERY.includes(p.canal) ? p.canal : "balcao";
  pdv.tipo = p.tipo; pdv.pag = p.pagamento;
  pdv.cliente = { nome: p.cliente_nome === "Balcão" ? "" : p.cliente_nome, tel: p.cliente_telefone || "", end: p.endereco || "", bairro_id: bairro?.id || null,
    taxaManual: p.tipo === "entrega" ? String(num(p.taxa_entrega).toFixed(2)).replace(".", ",") : "", mesa: p.mesa || "", obs: p.observacao || "",
    troco: p.troco_para ? String(p.troco_para) : "", ext: p.id_externo || "", totalApp: p.total_app != null ? String(p.total_app) : "" };
  if (faltou.length) aviso("Não achei no cardápio (adicione de novo): " + faltou.join(", "), "info");
  if (location.hash === "#pdv") telaPdv(); else location.hash = "pdv";
}

function seloCanal(p) {
  if (!p.canal || p.canal === "cardapio") return "";
  const c = CANAIS[p.canal] || { curto: p.canal, fundo: "#eee", texto: "#333" };
  return `<span class="badge" style="background:${c.fundo};color:${c.texto}">${esc(c.curto)}${p.id_externo ? " nº " + esc(p.id_externo) : ""}</span>`;
}

function badgePagamento(p) {
  if (p.pagamento === "fiado") return p.fiado_pago_em ? `<span class="badge ok">✓ Fiado recebido</span>` : `<span class="badge alerta">📝 FIADO</span>`;
  if (p.pagamento === "pago_app") return `<span class="badge ok">✓ PAGO NO APP</span>`;
  if (p.pagamento === "caixa" && p.pagamento_status !== "pago") return p.tipo === "mesa" ? `<span class="badge alerta">💰 paga no caixa</span>` : `<span class="badge alerta">⏳ NÃO PAGOU AINDA</span>`;
  if (p.pagamento_status === "pago") return `<span class="badge ok">✓ PAGO · ${esc(NOMES_PAGAMENTO[p.pagamento])}</span>`;
  if (p.pagamento === "pix_entrega") return `<span class="badge roxo">💠 Pix a confirmar</span>`;
  if (p.pagamento_status === "na_entrega") return `<span class="badge">${esc(NOMES_PAGAMENTO[p.pagamento])}</span>`;
  return `<span class="badge alerta">${esc(NOMES_PAG_STATUS[p.pagamento_status])}</span>`;
}

// tempo desde o pedido: amarelo/vermelho quando está demorando
function atualizarTempos() {
  document.querySelectorAll(".tempo[data-desde]").forEach((el) => {
    const min = Math.max(0, Math.floor((Date.now() - new Date(el.dataset.desde)) / 60000));
    const [aten, atras] = el.dataset.st === "novo" ? [5, 10] : [35, 55];
    el.textContent = min < 60 ? `${min} min` : `${Math.floor(min / 60)}h${String(min % 60).padStart(2, "0")}`;
    el.classList.toggle("atencao", min >= aten && min < atras); el.classList.toggle("atrasado", min >= atras);
    el.title = el.dataset.st === "novo" ? "Esperando aceitar" : "Tempo desde o pedido";
  });
}
setInterval(atualizarTempos, 30000);

// "qua 26/11 às 11:30"
const textoAgenda = (ts) => { const d = new Date(ts); return `${DIAS[d.getDay()].slice(0, 3).toLowerCase()} ${d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })} às ${d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`; };
// pedido agendado para daqui a mais de 1 hora: não toca a campainha ainda
const agendadoLonge = (p) => p.agendado_para && new Date(p.agendado_para) - Date.now() > 3600000;

// previsão de entrega/retirada: hora do pedido (ou do agendamento) + o tempo configurado na loja ("40–60 min")
function previsao(p) {
  if (!["entrega", "retirada"].includes(p.tipo)) return null;
  const n = String((p.tipo === "entrega" ? loja.tempo_entrega : loja.tempo_retirada) || "").match(/\d+/g)?.map(Number);
  if (!n?.length) return null;
  const [a, b] = [Math.min(...n.slice(0, 2)), Math.max(...n.slice(0, 2))];
  const base = new Date(p.agendado_para || p.criado_em).getTime();
  const ini = new Date(base + (p.agendado_para ? 0 : a) * 60000), fim = new Date(base + (p.agendado_para ? 0 : b) * 60000);
  const h = (d) => d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  const texto = p.agendado_para || a === b ? h(fim) : `${h(ini)} – ${h(fim)}`;
  // atrasado: ainda não ficou pronto (ou, na entrega, ainda não saiu) depois do horário previsto
  const atrasado = (["novo", "preparo"].includes(p.status) || (p.status === "pronto" && p.tipo === "entrega")) && Date.now() > fim.getTime() + (p.agendado_para ? 15 * 60000 : 0);
  return { texto, atrasado, rotulo: p.tipo === "entrega" ? "Entrega prevista" : "Retirada prevista" };
}

function cardPedido(p) {
  const proximo = {
    novo: ["preparo", "✓ Aceitar pedido"], preparo: ["pronto", "Pronto"],
    pronto: p.tipo === "entrega" ? ["saiu", "🛵 Saiu para entrega"] : p.tipo === "mesa" ? ["entregue", "🍽️ Servido na mesa"] : p.tipo === "local" ? ["entregue", "🍽️ Servido"] : ["entregue", "Retirado pelo cliente"],
    saiu: ["entregue", "Entregue"],
  }[p.status];
  const ent = entregadores.find((e) => e.id === p.entregador_id);
  return `<div class="card ${p.status === "novo" ? "piscar" : ""}" data-id="${p.id}">
    <div class="topo"><b>#${p.numero}</b><span style="display:flex;gap:.3rem;align-items:center">${seloCanal(p)}<span class="muted">${hora(p.criado_em)}</span>${["novo", "preparo", "pronto", "saiu"].includes(p.status) ? `<span class="tempo" data-desde="${p.criado_em}" data-st="${p.status}"></span>` : ""}</span></div>
    ${faltaImprimir(p) ? `<div class="linha"><span class="badge perigo">🖨 ainda não saiu na impressora</span></div>` : ""}
    ${p.agendado_para ? `<div class="linha"><span class="badge-agenda">📅 Agendado: ${textoAgenda(p.agendado_para)}</span></div>` : ""}
    <div class="linha"><b>${esc(p.cliente_nome)}</b>${p.cliente_telefone ? ` · ${esc(foneBonito(p.cliente_telefone))}` : ""}</div>
    ${p.empresa ? `<div class="linha">🏢 <b>${esc(p.empresa)}</b></div>` : ""}
    <div class="linha">${p.tipo === "entrega" ? `🛵 ${esc(p.endereco)}${p.bairro ? ` <b>· ${esc(p.bairro)}</b>` : ""}` : p.tipo === "mesa" ? `<b style="font-size:1.05rem">🍽️ MESA ${esc(p.mesa)}</b>` : p.tipo === "local" ? `<b>🍽️ Comer no local</b>` : "🏪 Retirada no local"}${p.editado_em ? ` <small class="muted">· editado ${hora(p.editado_em)}</small>` : ""}</div>
    ${(() => { const pv = ["entregue", "cancelado"].includes(p.status) ? null : previsao(p); return pv ? `<div class="linha"><span class="badge-prev ${pv.atrasado ? "atrasado" : ""}">🕒 ${pv.rotulo}: <b>${pv.texto}</b>${pv.atrasado ? " · ATRASADO" : ""}</span></div>` : ""; })()}
    <ul>${(p.itens || []).map((it) => `<li><b>${it.quantidade}x</b> ${esc(it.nome)}
      ${(it.adicionais || []).map((a) => `<small>+ ${a.quantidade > 1 ? a.quantidade + "x " : ""}${esc(a.nome)}</small>`).join("")}
      ${it.observacao ? `<small>📝 ${esc(it.observacao)}</small>` : ""}${it.para ? `<small>👤 ${esc(it.para)}</small>` : ""}</li>`).join("")}</ul>
    ${p.observacao ? `<div class="linha">📝 ${esc(p.observacao)}</div>` : ""}
    <div class="linha" style="display:flex;justify-content:space-between;align-items:center;gap:.4rem"><b style="font-size:1rem">${brl(p.total)}</b>${badgePagamento(p)}</div>
    ${num(p.desconto) ? `<div class="linha muted">Desconto ${esc(p.cupom_codigo || "")}: −${brl(p.desconto)}</div>` : ""}
    ${p.status === "entregue" && p.entregue_com_codigo ? `<div class="linha muted">🔐 Entregue com o código do cliente</div>` : ""}
    ${p.entrega_pelo_app ? `<div class="linha"><span class="badge-agenda">🛵 Entrega feita pelo ${esc(CANAIS[p.canal]?.nome || p.canal)}</span></div>` : ""}
    ${p.troco_para ? `<div class="linha">💵 Troco para ${brl(p.troco_para)} <b>(levar ${brl(p.troco_para - p.total)})</b></div>` : ""}
    ${p.tipo === "entrega" && !p.entrega_pelo_app && entregadores.length ? `<div class="linha"><select class="campo" data-entregador>
      <option value="">— escolher entregador —</option>${entregadores.filter((e) => e.ativo || e.id === p.entregador_id).map((e) => `<option value="${e.id}" ${e.id === p.entregador_id ? "selected" : ""}>${esc(e.nome)}</option>`).join("")}</select></div>` : ""}
    <div class="acoes">
      ${proximo ? `<button class="btn ${p.status === "novo" ? "ok" : "escuro"} principal" data-acao="status" data-para="${proximo[0]}">${proximo[1]}</button>` : ""}
      ${p.pagamento === "caixa" && p.pagamento_status !== "pago" ? `<button class="btn ${p.tipo === "mesa" ? "sec" : "ok"} peq" data-acao="receber">💰 Receber</button>` : ""}
      ${p.tipo === "mesa" && !p.mesa_fechada_em ? `<button class="btn sec peq" data-acao="contamesa">🧾 Conta da mesa</button>` : ""}
      ${p.pagamento === "pix_entrega" && p.pagamento_status !== "pago" ? `<button class="btn sec peq" data-acao="qrpix">💠 QR Pix</button>${p.cliente_telefone ? `<button class="btn sec peq" data-acao="enviarpix">📲 Enviar Pix</button>` : ""}<button class="btn sec peq" data-acao="pago">✓ Marcar pago</button>` : ""}
      <button class="btn sec peq" data-acao="imprimir">🖨 Imprimir</button>
      ${podeEditar(p) ? `<button class="btn sec peq" data-acao="editar">✏️ Editar</button>` : ""}
      ${(p.itens || []).some((it) => it.para) ? `<button class="btn sec peq" data-acao="etiquetas">🏷 Etiquetas</button>` : ""}
      ${p.cliente_telefone ? `<button class="btn sec peq" data-acao="whats">💬 Cliente</button>` : ""}
      ${ent?.telefone ? `<button class="btn sec peq" data-acao="whatsent">🛵 Entregador</button>` : ""}
      <button class="btn perigo peq" data-acao="cancelar">Cancelar</button>
    </div></div>`;
}

let buscaPed = "";
const casaBusca = (p, t) => {
  if (!t) return true;
  const sem = (x) => String(x || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const tt = sem(t).trim(), dig = tt.replace(/\D/g, "");
  if (/^#?\d{1,4}$/.test(tt)) return String(p.numero) === dig || sem(p.id_externo) === dig;
  return sem(p.cliente_nome).includes(tt) || (dig.length >= 4 && String(p.cliente_telefone || "").includes(dig)) || sem(p.id_externo) === tt
    || sem(p.endereco).includes(tt) || (p.itens || []).some((it) => sem(it.nome).includes(tt));
};
// não redesenha enquanto a pessoa está clicando ou com a lista de entregador aberta (o clique se perdia)
let apertando = 0, redesenhar = null;
addEventListener("pointerdown", () => { apertando = Date.now(); }, true);
for (const ev of ["pointerup", "pointercancel"]) addEventListener(ev, () => { setTimeout(() => { apertando = 0; }, 0); }, true);
function telaPedidos() {
  const lista = document.activeElement;
  if ((apertando && Date.now() - apertando < 1500) || (lista?.matches?.("select[data-entregador]") && Date.now() - ultimoToque < 20000)) {
    clearTimeout(redesenhar); redesenhar = setTimeout(() => { if (aba === "pedidos") telaPedidos(); }, 400); return;
  }
  clearTimeout(redesenhar);
  desenharPedidos();
}
// um pedido com dado estranho não pode derrubar o quadro inteiro
function cardSeguro(p) {
  try { return cardPedido(p); }
  catch (e) { registrarErro("cartão do pedido", e); return `<div class="card" data-id="${esc(p.id)}"><div class="topo"><b>#${esc(p.numero)}</b></div><div class="linha"><b>${esc(p.cliente_nome)}</b></div><div class="acoes"><button class="btn sec peq" data-acao="imprimir">🖨 Imprimir</button></div></div>`; }
}
function desenharPedidos() {
  jaImp = impressos(); setTimeout(() => { jaImp = null; }, 0);
  const focoBusca = document.activeElement?.id === "pedBusca" ? document.activeElement.selectionStart : null;
  const lista = [...pedidos.values()].filter((p) => casaBusca(p, buscaPed)).sort((a, b) => (a.agendado_para || a.criado_em).localeCompare(b.agendado_para || b.criado_em));
  const de = (...st) => lista.filter((p) => st.includes(p.status));
  const ini = hoje0().toISOString();
  const validos = [...pedidos.values()].filter((p) => p.criado_em >= ini && !["cancelado", "aguardando_pagamento"].includes(p.status));
  const aguard = de("aguardando_pagamento");
  const fim = lista.filter((p) => ["entregue", "cancelado"].includes(p.status) && p.criado_em >= ini).reverse();
  const novos = de("novo"), preparo = de("preparo"), prontos = de("pronto", "saiu");
  // pedidos de app entregues pelo nosso entregador: a loja precisa dar baixa no app deles
  const baixas = lista.filter((p) => p.status === "entregue" && APPS_DELIVERY.includes(p.canal) && p.tipo === "entrega" && !p.entrega_pelo_app
    && !p.baixa_app_em && !p.codigo_entrega && !(p.canal === "ifood" && p.api_pedido_id && p.precisa_codigo_app));
  if (colMovel == null) colMovel = novos.length ? 0 : preparo.length ? 1 : 0;
  if (novos.length && colMovelVisto < novos.length) { colMovel = 0; colMovelVisto = novos.length; } // pedido novo chegou: mostra a aba Novos
  if (!novos.length) colMovelVisto = 0;
  let nCol = -1;
  const col = (titulo, cor, arr) => `<div class="coluna ${++nCol === colMovel ? "vis" : ""}"><h3><span class="ponto" style="background:${cor}"></span>${titulo}<span class="n">${arr.length}</span></h3>
    ${arr.map(cardSeguro).join("") || `<p class="vazio">Nenhum pedido</p>`}</div>`;
  C().innerHTML = `
    <div class="topo-pag">${botaoMenu()}<h1>Pedidos</h1>
      <div class="resumo-dia">
        <span class="badge">Hoje: <b>&nbsp;${validos.length}</b>&nbsp;pedidos</span>
        <span class="badge ok">${brl(validos.reduce((s, p) => s + num(p.total), 0))}</span>
        ${conexao === "SUBSCRIBED" ? `<span class="badge ok">● ao vivo</span>` : `<span class="badge alerta">● atualizando a cada 20 s</span>`}
        <button class="badge chip-acao ${loja.aceitar_auto ? "ok" : ""}" id="btnAceiteAuto" title="Aceitar os pedidos sozinho (vão direto para Em preparo)">${loja.aceitar_auto ? "✓ aceite automático" : "aceite manual"}</button>
        <button class="badge chip-acao" id="editTempo" title="Mudar o tempo mostrado no cardápio">⏱ ${esc(loja.tempo_entrega)} ✎</button>
        <button class="badge chip-acao ${impAuto() ? "ok" : ""}" id="btnImpAuto" title="Impressão automática neste aparelho">🖨 ${impAuto() === "chegar" ? "auto: ao chegar" : impAuto() === "aceitar" ? "auto: ao aceitar" : "impressão"}</button>
        <button class="btn peq" onclick="location.hash='pdv'" id="novoBalcao">+ Lançar pedido</button>
      </div></div>
    <div class="busca-ped"><input class="campo" id="pedBusca" placeholder="🔎 Pesquisar pedido: nº, nome, telefone, endereço ou produto" value="${esc(buscaPed)}" autocomplete="off">
      ${buscaPed ? `<button class="btn sec peq" id="pedBuscaLimpa">× limpar</button><button class="btn sec peq" id="pedBuscaTodos">Procurar em todos os dias →</button>` : ""}</div>
    ${buscaPed ? `<p class="muted" style="margin:.2rem 0 .6rem">Mostrando só os pedidos de hoje que combinam com "<b>${esc(buscaPed)}</b>".</p>` : ""}
    ${somAtivo && audio && audio.state !== "running" ? `<div class="aviso-som"><span>🔔 Clique em qualquer lugar da tela para liberar o som da campainha.</span></div>` : ""}
    ${!somAtivo ? `<div class="aviso-som"><span>🔔 O som de novos pedidos está desligado.</span><button class="btn peq" id="ligaSom">Ligar campainha</button></div>` : ""}
    <div class="abas-col">${[["Novos", novos.length, "#dc2626"], ["Em preparo", preparo.length, "#d97706"], ["Prontos", prontos.length, "#16a34a"]]
      .map(([t, n, cor], i) => `<button data-col="${i}" class="${i === colMovel ? "ativo" : ""}"><i style="background:${cor}"></i>${t}<b>${n}</b></button>`).join("")}</div>
    <div class="quadro">${col("Novos", "#dc2626", novos)}${col("Em preparo", "#d97706", preparo)}${col("Prontos / em entrega", "#16a34a", prontos)}</div>
    ${aguard.length ? `<div class="caixa" style="margin-top:1rem"><h2>Aguardando pagamento online (${aguard.length})</h2><table class="t">${aguard.map((p) =>
      `<tr><td>#${p.numero}</td><td>${hora(p.criado_em)}</td><td>${esc(p.cliente_nome)}</td><td>${esc(NOMES_PAGAMENTO[p.pagamento])}</td><td class="num">${brl(p.total)}</td></tr>`).join("")}</table></div>` : ""}
    ${baixas.length ? `<div class="caixa baixa-app" style="margin-top:1rem"><h2>📲 Dar baixa nos apps (${baixas.length})</h2>
      <p class="muted" style="margin-top:0">Entregues pelos seus entregadores. Abra o app (iFood, aiqfome…), confirme a entrega com o código e clique em <b>✓ Baixa feita</b>.</p>
      <table class="t"><tr><th>#</th><th>App</th><th>Nº no app</th><th>Cliente</th><th>Código</th><th>Entregue</th><th></th></tr>${baixas.map((p) =>
        `<tr><td>#${p.numero}</td><td>${seloCanal(p)}</td><td>${esc(p.id_externo || "—")}</td><td>${esc(p.cliente_nome)}</td>
        <td>${p.codigo_app ? `<b class="codigo-app">${esc(p.codigo_app)}</b>` : `<span class="muted">sem código</span>`}</td><td>${hora(p.atualizado_em)}${entregadores.find((e) => e.id === p.entregador_id) ? " · " + esc(entregadores.find((e) => e.id === p.entregador_id).nome) : ""}</td>
        <td><button class="btn ok peq" data-baixa="${p.id}">✓ Baixa feita</button></td></tr>`).join("")}</table></div>` : ""}
    <div class="caixa" style="margin-top:1rem"><h2>Finalizados hoje (${fim.length})</h2>
      ${fim.length ? `<table class="t"><tr><th>#</th><th>Hora</th><th>Cliente</th><th>Tipo</th><th>Situação</th><th class="num">Total</th><th></th></tr>${fim.map((p) =>
        `<tr><td>#${p.numero}</td><td>${hora(p.criado_em)}</td><td>${esc(p.cliente_nome)}</td><td>${rotuloTipo(p)} ${seloCanal(p)}</td>
        <td>${p.status === "cancelado" ? `<span class="badge perigo">Cancelado</span>` : `<span class="badge ok">Entregue</span>`} ${p.status !== "cancelado" ? badgePagamento(p) : ""}</td>
        <td class="num">${brl(p.total)}</td><td class="num" style="white-space:nowrap"><button class="btn sec peq" data-reimprimir="${p.id}">🖨</button>${podeEditar(p) ? ` <button class="btn sec peq" data-editarfim="${p.id}" title="Editar">✏️</button>` : ""}${p.pagamento === "pix_entrega" && p.pagamento_status !== "pago" && p.status !== "cancelado" ? ` <button class="btn sec peq" data-pagofim="${p.id}">✓ pago</button>` : ""}${p.pagamento === "caixa" && p.pagamento_status !== "pago" && p.status !== "cancelado" ? ` <button class="btn ok peq" data-receberfim="${p.id}">💰 Receber</button>` : ""}</td></tr>`).join("")}</table>` : `<p class="vazio">Nenhum ainda</p>`}
    </div>`;
  atualizarTempos();
  $("#ligaSom")?.addEventListener("click", () => ligarSom(true));
  $("#editTempo").onclick = editarTempo;
  $("#btnAceiteAuto").onclick = async () => {
    const novo = !loja.aceitar_auto;
    if (!(await confirmar(novo ? "Ligar o aceite automático?" : "Desligar o aceite automático?",
      novo ? "Todo pedido que chegar vai direto para <b>Em preparo</b> (o cliente já recebe a mensagem de que está sendo preparado)." : "Os pedidos vão chegar em <b>Novos</b> e alguém precisa clicar em Aceitar.", { botao: novo ? "Ligar" : "Desligar" }))) return;
    const { error } = await sb.from("loja").update({ aceitar_auto: novo }).eq("id", 1);
    if (error) return aviso(error.message, "erro");
    if (novo) { const { data } = await sb.from("pedidos").update({ status: "preparo" }).eq("status", "novo").is("api_pedido_id", null).select("id"); if (data?.length) aviso(`${data.length} pedido(s) que estavam em Novos foram aceitos`, "ok"); }
    await carregarLoja(); await carregarPedidos(); telaPedidos();
  };
  $("#btnImpAuto").onclick = configurarImpAuto;
  C().querySelectorAll("[data-col]").forEach((b) => b.onclick = () => { colMovel = Number(b.dataset.col); telaPedidos(); });
  C().querySelectorAll(".card [data-acao]").forEach((b) => b.onclick = () => acao(b.dataset.acao, b.closest(".card").dataset.id, b.dataset.para));
  C().querySelectorAll(".card [data-entregador]").forEach((s) => s.onchange = async () => {
    const id = s.closest(".card").dataset.id;
    s.blur();
    const { data, error } = await sb.from("pedidos").update({ entregador_id: s.value || null }).eq("id", id).select().single();
    if (error) return aviso(error.message, "erro");
    pedidos.set(id, data); telaPedidos();
  });
  C().querySelectorAll("[data-reimprimir]").forEach((b) => b.onclick = () => imprimir(pedidos.get(b.dataset.reimprimir)));
  C().querySelectorAll("[data-pagofim]").forEach((b) => b.onclick = () => acao("pago", b.dataset.pagofim));
  C().querySelectorAll("[data-baixa]").forEach((b) => b.onclick = async () => {
    b.disabled = true;
    const { data, error } = await sb.from("pedidos").update({ baixa_app_em: new Date().toISOString() }).eq("id", b.dataset.baixa).select().single();
    if (error) { b.disabled = false; return aviso(error.message, "erro"); }
    pedidos.set(data.id, data); telaPedidos();
  });
  C().querySelectorAll("[data-receberfim]").forEach((b) => b.onclick = () => acao("receber", b.dataset.receberfim));
  C().querySelectorAll("[data-editarfim]").forEach((b) => b.onclick = () => editarPedido(pedidos.get(b.dataset.editarfim)));
  const ib = $("#pedBusca");
  const mbl = $("#mBusca"); if (mbl && document.activeElement !== mbl && mbl.value !== buscaPed) mbl.value = buscaPed;
  let tB; ib.oninput = () => { clearTimeout(tB); tB = setTimeout(() => { buscaPed = ib.value; telaPedidos(); }, 250); };
  ib.onkeydown = (e) => { if (e.key === "Escape") { buscaPed = ""; telaPedidos(); } if (e.key === "Enter" && buscaPed && !lista.length) $("#pedBuscaTodos")?.click(); };
  if (focoBusca != null) { ib.focus(); ib.setSelectionRange(focoBusca, focoBusca); }
  $("#pedBuscaLimpa")?.addEventListener("click", () => { buscaPed = ""; telaPedidos(); });
  $("#pedBuscaTodos")?.addEventListener("click", () => { histFiltro.busca = buscaPed; if (["hoje", "ontem"].includes(histFiltro.periodo)) histFiltro.periodo = "30"; location.hash = "historico"; });
}

async function atualizarPedido(id, campos) {
  const atual = pedidos.get(id);
  let qy = sb.from("pedidos").update(campos).eq("id", id);
  // mudança de status só vale se ninguém mexeu no pedido em outro aparelho nesse meio tempo
  if ("status" in campos && atual) qy = qy.eq("status", atual.status);
  const { data, error } = await qy.select().maybeSingle();
  if (error || !data) {
    const { data: novo } = await sb.from("pedidos").select("*").eq("id", id).maybeSingle();
    if (novo) { pedidos.set(id, novo); if (aba === "pedidos") telaPedidos(); }
    aviso(error ? "Não foi possível atualizar: " + error.message
      : `Outra pessoa já mudou este pedido (agora está: ${NOMES_STATUS[novo?.status] ?? "?"}). A tela foi atualizada.`, "erro");
    return null;
  }
  pedidos.set(id, data);
  if (aba === "pedidos") telaPedidos();
  return data;
}

const MSG_STATUS = {
  novo: "recebemos seu pedido! 😊",
  preparo: "seu pedido foi aceito e já está em preparo! 👨‍🍳",
  pronto: "seu pedido está pronto para retirada! 🏪",
  saiu: "seu pedido saiu para entrega! 🛵",
  entregue: "obrigado pela preferência! 😊",
  cancelado: "infelizmente seu pedido precisou ser cancelado.",
};

async function acao(tipo, id, para) {
  const p = pedidos.get(id);
  if (tipo === "status") {
    const ok = await atualizarPedido(id, { status: para });
    if (ok && para === "preparo" && impAuto() === "aceitar" && !impressos().has(id)) imprimir(pedidos.get(id) || p, { auto: true }).then((r) => { if (r === "presa" && !filaImp.includes(id)) { filaImp.push(id); mostrarEsperaImp(); } });
    return ok;
  }
  if (tipo === "imprimir") return imprimir(p);
  if (tipo === "etiquetas") return imprimirEtiquetas(p);
  if (tipo === "whats") {
    const msg = `Olá, ${p.cliente_nome.split(" ")[0]}! Pedido #${p.numero}: ${MSG_STATUS[p.status] ?? "estamos com seu pedido."}`;
    return window.open(`https://wa.me/${foneWhats(p.cliente_telefone)}?text=${encodeURIComponent(msg)}`, "_blank");
  }
  if (tipo === "whatsent") {
    const e = entregadores.find((x) => x.id === p.entregador_id);
    const msg = `🛵 Entrega #${p.numero}\n${p.cliente_nome}${p.cliente_telefone ? " — " + foneBonito(p.cliente_telefone) : ""}\n📍 ${p.endereco}${p.bairro ? " — " + p.bairro : ""}\n💰 ${brl(p.total)} — ${NOMES_PAGAMENTO[p.pagamento]}${p.pagamento_status === "pago" ? " (JÁ PAGO)" : ""}${p.troco_para ? `\n💵 Levar troco para ${brl(p.troco_para)}` : ""}\nMapa: https://maps.google.com/?q=${p.entrega_lat != null ? `${p.entrega_lat},${p.entrega_lng}` : encodeURIComponent((p.endereco || "") + " " + (p.bairro || ""))}`;
    return window.open(`https://wa.me/${foneWhats(e.telefone)}?text=${encodeURIComponent(msg)}`, "_blank");
  }
  if (tipo === "enviarpix") {
    if (!loja.chave_pix) return aviso("Cadastre a chave Pix em Loja.", "erro");
    return enviarPixWhats(p);
  }
  if (tipo === "qrpix") return mostrarPix(p);
  if (tipo === "editar") return editarPedido(p);
  if (tipo === "pago") return atualizarPedido(id, { pagamento_status: "pago" });
  if (tipo === "contamesa") return abrirContaMesa(p.mesa);
  if (tipo === "receber") { // mesa / balcão "não pagou ainda": cliente pagou → grava a forma real
    const p = pedidos.get(id); if (!p) return;
    const forma = await new Promise((ok) => {
      const f = abrirModal(`<h2 style="margin:0 0 .3rem">💰 Receber — #${p.numero}</h2><p class="muted" style="margin:0 0 .8rem">${p.mesa ? "Mesa " + esc(p.mesa) + " · " : ""}<b>${brl(p.total)}</b><br>Como o cliente pagou?</p>
        <div class="seg">${[["dinheiro", "💵 Dinheiro"], ["cartao_entrega", "💳 Cartão"], ["pix_entrega", "💠 Pix"]].map(([v, t]) => `<button data-f="${v}">${t}</button>`).join("")}</div>`, 420);
      f.querySelectorAll("[data-f]").forEach((b) => b.onclick = () => { f.remove(); ok(b.dataset.f); });
      f.querySelector(".fechar").addEventListener("click", () => ok(null));
    });
    if (forma) { await atualizarPedido(id, { pagamento: forma, pagamento_status: "pago" }); aviso(`#${p.numero} recebido`, "ok"); }
    return;
  }
  if (tipo === "cancelar") {
    const r = await formulario({ titulo: `Cancelar o pedido #${p.numero}?`, texto: `${esc(p.cliente_nome)} · ${brl(p.total)}`,
      campos: [{ nome: "motivo", rotulo: "Motivo do cancelamento", tipo: "textarea", opcional: true, placeholder: "Escreva ou toque numa sugestão" }],
      sugestoes: ["Cliente desistiu", "Produto em falta", "Endereço fora da área", "Pedido duplicado", "Loja fechando"],
      botao: "Cancelar pedido", perigo: true, cancelar: "Voltar" });
    if (!r) return;
    if (await atualizarPedido(id, { status: "cancelado", motivo_cancelamento: r.motivo || "Cancelado pela loja" })) aviso(`Pedido #${p.numero} cancelado`, "ok");
    if (p.pagamento_status === "pago" && ["pix_online", "cartao_online"].includes(p.pagamento)) confirmar("Estorno necessário", "Este pedido foi pago online. Faça o estorno pelo painel do Mercado Pago.", { botao: "Entendi", cancelar: "Fechar" });
  }
}

// ----- cupom impresso (impressora térmica 80 mm ou 58 mm) -----
const confImp = () => { try { return { papel: localStorage.getItem("impPapel") || "80", vias: Number(localStorage.getItem("impVias") || 1), recuo: localStorage.getItem("impRecuo") ?? "6" }; } catch { return { papel: "80", vias: 1, recuo: "6" }; } };
// largura que o texto ocupa no papel: a térmica não imprime até a borda, então deixa uma folga à direita (ajustável)
const areaUtil = () => { const { papel, recuo } = confImp(); return (papel === "58" ? 52 : 74) - (Number(recuo) || 0); };
function cupomHtml(p, via = "") {
  const ent = entregadores.find((x) => x.id === p.entregador_id);
  const canal = CANAIS[p.canal];
  const dt = new Date(p.criado_em);
  const tipo = p.tipo === "entrega" ? "🛵 ENTREGA" : p.tipo === "mesa" ? `🍽️ MESA ${esc(p.mesa || "")}` : p.tipo === "local" ? "🍽️ COMER NO LOCAL" : "🏪 RETIRADA";
  const pago = p.pagamento_status === "pago" || p.pagamento === "pago_app";
  const troco = p.pagamento === "dinheiro" && p.troco_para ? num(p.troco_para) - num(p.total) : null;
  const ln = (a, b, cls = "") => `<div class="ln ${cls}"><span>${a}</span><span>${b}</span></div>`;
  return `<section class="cupom">
    ${via ? `<div class="via">${via}</div>` : ""}
    ${loja.logo_impressao_url ? `<img class="logo" src="${esc(srcLogo())}" alt="">` : ""}
    <div class="loja">${esc(loja.nome)}</div>
    <div class="num">#${p.numero}</div>
    <div class="data">${dt.toLocaleDateString("pt-BR")} às ${dt.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}</div>
    ${p.canal && p.canal !== "cardapio" ? `<div class="canal">${esc(canal?.nome || p.canal)}${p.id_externo ? ` · Nº ${esc(p.id_externo)}` : ""}</div>` : ""}
    <div class="tipo">${tipo}</div>
    ${p.agendado_para ? `<div class="tipo">📅 AGENDADO<br>${textoAgenda(p.agendado_para).toUpperCase()}</div>` : ""}
    ${(() => { const pv = previsao(p); return pv && !p.agendado_para ? `<div class="prev">🕒 ${pv.rotulo.toUpperCase()}<br><b>${pv.texto}</b></div>` : ""; })()}

    <div class="bloco">
      <div class="cli">${esc(p.cliente_nome)}</div>
      ${p.empresa ? `<div>🏢 ${esc(p.empresa)}</div>` : ""}
      ${p.cliente_telefone ? `<div>📞 ${esc(foneBonito(p.cliente_telefone))}</div>` : ""}
      ${p.tipo === "entrega" ? `<div class="end">${esc(p.endereco || "")}</div>${p.bairro ? `<div class="bairro">${esc(p.bairro)}</div>` : ""}` : ""}
    </div>

    <div class="titulo">ITENS</div>
    ${(p.itens || []).map((it) => `<div class="item">
      <div class="ln"><span><b class="q">${it.quantidade}x</b> <b>${esc(it.nome)}</b></span><span>${brl(it.total)}</span></div>
      ${(it.adicionais || []).map((a) => `<div class="ad">+ ${a.quantidade > 1 ? a.quantidade + "x " : ""}${esc(a.nome)}</div>`).join("")}
      ${it.observacao ? `<div class="obs-item">⚠ ${esc(it.observacao)}</div>` : ""}
      ${it.para ? `<div class="ad">👤 <b>${esc(it.para)}</b></div>` : ""}
    </div>`).join("")}

    ${p.observacao ? `<div class="obs">📝 OBSERVAÇÃO<br><b>${esc(p.observacao)}</b></div>` : ""}

    <div class="totais">
      ${ln("Subtotal", brl(p.subtotal))}
      ${num(p.taxa_entrega) ? ln("Entrega", brl(p.taxa_entrega)) : ""}
      ${num(p.desconto) ? ln(`Desconto${p.cupom_codigo ? " (" + esc(p.cupom_codigo) + ")" : ""}`, "−" + brl(p.desconto)) : ""}
      ${ln("TOTAL", brl(p.total), "total")}
    </div>

    ${p.pagamento === "fiado" ? `<div class="pag pago">📝 FIADO${p.fiado_pago_em ? ` · RECEBIDO ${dataBR(p.fiado_pago_em)}` : ""}<small>Fica na conta do cliente</small></div>
      <div class="assin">${p.assinatura ? `<img src="${esc(p.assinatura)}" alt="">` : "<br><br>"}<div class="linha-ass">${esc(p.cliente_nome)}</div></div>` : `<div class="pag ${pago ? "pago" : "cobrar"}">
      ${pago ? `✓ PAGO${p.pagamento === "pago_app" ? " NO APP" : ""}<small>${esc(NOMES_PAGAMENTO[p.pagamento] || "")}</small>`
        : `COBRAR ${brl(p.total)}<small>${esc(NOMES_PAGAMENTO[p.pagamento] || "")}</small>`}
    </div>`}
    ${troco != null && troco > 0 ? `<div class="troco">💵 Troco para ${brl(p.troco_para)}<br>LEVAR <b>${brl(troco)}</b> DE TROCO</div>` : ""}
    ${ent ? `<div class="entregador">Entregador: <b>${esc(ent.nome)}</b></div>` : ""}
    <div class="rodape">Obrigado pela preferência! 😊</div>
  </section>`;
}
// ----- Impressão ISOLADA -----
// O comando de imprimir do navegador congela a página inteira até a impressora responder. Com impressora lenta, desligada ou uma
// impressora de rede "fantasma" no Windows isso levava de segundos a minutos: o painel travava e a pessoa tinha que reiniciar o PC.
// Agora cada cupom é montado num quadro isolado (sandbox), que o navegador roda em OUTRO processo: quem espera a impressora é ele,
// e o painel continua recebendo pedido e tocando a campainha. Com o atalho "Painel Marmitaria" (--kiosk-printing) sai direto.
const PROGRAMA_CUPOM = `(function () {
  var houve = false, gerou = false, q = matchMedia("print"), viu = function () { gerou = true; };
  if (q.addEventListener) q.addEventListener("change", viu); else q.addListener(viu);
  addEventListener("beforeprint", function () { houve = true; });
  addEventListener("message", function (e) {
    var m = e.data || {}; if (e.source !== parent || m.imp !== "imprimir") return;
    var fotos = [].map.call(document.images, function (i) { return i.complete ? 0 : new Promise(function (ok) { i.onload = i.onerror = ok; }); });
    Promise.race([Promise.all(fotos), new Promise(function (ok) { setTimeout(ok, 2500); })]).then(function () { setTimeout(function () {
      if (m.papel) { // tamanho do papel = tamanho exato do cupom (senão o Chrome usa uma folha A4 e corta o pedido comprido)
        var partes = [].map.call(document.querySelectorAll(".cupom, .et"), function (x) { return x.getBoundingClientRect().height; });
        var altura = partes.length > 1 ? Math.max.apply(null, partes) : document.body.scrollHeight;
        var st = document.createElement("style"); // + margens e folga para o corte; sempre mais alto que largo, senão o Chrome deita o papel
        st.textContent = "@page { size: " + m.papel + "mm " + Math.max(Math.ceil(altura * 25.4 / 96 + 10), m.papel + 1) + "mm; margin: 2mm; }";
        document.head.appendChild(st);
      }
      var t = Date.now(), erro = "", ms, n = 0; houve = gerou = false;
      try { print(); } catch (x) { erro = String((x && x.message) || x); }
      ms = Date.now() - t;
      (function conferir() { // "gerou": o navegador montou o cupom de verdade. Sem isso, a pessoa clicou em Cancelar antes: nada saiu no papel
        if (gerou || erro || !houve || ++n > 40) parent.postMessage({ imp: "fim", ms: ms, gerou: gerou, erro: erro || (houve ? "" : "bloqueada") }, "*");
        else setTimeout(conferir, 50);
      })();
    }, 120); });
  });
  parent.postMessage({ imp: "pronto" }, "*");
})();`;
// só o Chrome/Edge de computador roda o quadro isolado em outro processo; nos outros aparelhos vai do jeito comum
let isolar = /Windows|Linux x86|X11|Macintosh|CrOS/.test(navigator.userAgent) && /Chrome\//.test(navigator.userAgent) && !/Mobile|Android/.test(navigator.userAgent);
const guardado = (k, padrao) => { try { return JSON.parse(localStorage.getItem(k)) ?? padrao; } catch { return padrao; } };
const gravar = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch { /* sem espaço: segue sem lembrar */ } };
// Quanto as últimas impressões levaram: mostra se este computador imprime direto (atalho) ou se abre a janela para a pessoa confirmar
const temposImp = () => guardado("impTempos", []);
function anotarTempo(ms, auto) { gravar("impTempos", [...temposImp(), [ms, auto ? 1 : 0]].slice(-8)); }
function imprimeDireto() {
  if (rodandoComoApp() && /Windows/.test(navigator.userAgent)) return true; // aberto pelo atalho da área de trabalho
  return temposImp().filter(([ms]) => ms < 1200).length >= 2; // rápido demais para ter sido uma pessoa clicando em Imprimir
}
// Impressora que não responde: em vez de reabrir a janela de impressão sem parar por cima do painel, dá um tempo e tenta de novo sozinho
const impEspera = () => guardado("impEspera", null);
const impSuspensa = () => { const e = impEspera(); return !!e && Date.now() < e.ate && e.ate - Date.now() < 3600000; };
function suspenderImp() {
  const n = (impEspera()?.n || 0) + 1;
  gravar("impEspera", { n, ate: Date.now() + [1, 3, 5, 10][Math.min(n, 4) - 1] * 60000 });
  mostrarEsperaImp();
}
function retomarImp() { if (impEspera()) { gravar("impEspera", null); alerta("impfila", null); setTimeout(autoImprimir, 500); } }
function mostrarEsperaImp() {
  const e = impEspera();
  if (!e || !impAuto()) return alerta("impfila", null);
  const ps = filaImp.map((id) => pedidos.get(id)).filter(Boolean);
  alerta("impfila", `🖨 <b>A impressora não respondeu.</b> ${ps.length ? `${ps.length} pedido${ps.length > 1 ? "s" : ""} esperando para sair: ${ps.slice(0, 10).map((p) => "#" + esc(p.numero)).join(", ")}${ps.length > 10 ? "…" : ""}. ` : ""}Confira se ela está ligada, com papel e com o cabo firme. O painel tenta de novo sozinho às ${hora(e.ate)}. <a href="#" data-imp-agora>Tentar agora</a>`);
}
/** "Folha" onde o cupom é escrito. Quem imprime de verdade é mandarParaImpressora. */
function quadroImpressao() {
  const w = { html: "", document: { open() { w.html = ""; }, write(h) { w.html += h; }, close() {} } };
  return w;
}
// A janela de impressão do Chrome aparece por cima por um instante e "come" as letras: a impressão automática espera uma pausa de quem está digitando
let ultimaTecla = 0;
addEventListener("keydown", () => { ultimaTecla = Date.now(); }, true);
async function esperarDigitacao() {
  const ini = Date.now();
  while (Date.now() - ultimaTecla < 1500 && Date.now() - ini < 15000) await dormir(200);
  while (Date.now() - ultimoToque < 500 && Date.now() - ini < 17000) await dormir(100); // clique em andamento
}
let vezImp = Promise.resolve(), naFilaImp = 0;
/** Uma impressão por vez. Resolve quando foi para a impressora; rejeita se não saiu. */
function mandarParaImpressora(w, auto = false, { papel = Number(confImp().papel) || 80 } = {}) {
  naFilaImp++;
  if (!auto) setTimeout(() => { if (naFilaImp) aviso("🖨 Enviando para a impressora…", "info"); }, 1800);
  const r = vezImp.then(async () => {
    if (auto) await esperarDigitacao();
    return mandarAgora(w.html, papel, auto).catch((e) => {
      if (!isolar || e.message !== "bloqueada") throw e;
      isolar = false; registrarErro("impressão", new Error("impressão isolada recusada pelo navegador; usando o jeito comum"));
      return mandarAgora(w.html, papel, auto);
    });
  }).then(() => { retomarImp(); }).finally(() => { naFilaImp--; });
  vezImp = r.catch(() => {});
  return r;
}
let tituloPreso = "";
function avisarImpressoraPresa(seg) {
  const t = seg >= 12 ? "⚠ IMPRESSORA NÃO RESPONDE - clique em CANCELAR" : "";
  if (t !== tituloPreso) { tituloPreso = t; document.title = t || "Painel da loja"; } // a janela do Chrome cobre a tela: o título é o que sobra à vista
  alerta("impressora", !t ? null : `🖨 <b>A impressora está demorando para responder.</b> Se a janela de impressão ficou na frente, clique em <b>Cancelar</b> nela: o pedido fica guardado e sai depois. Confira se a impressora está ligada e com papel.`, "aviso");
}
function mandarAgora(html, papel, auto) {
  return new Promise((ok, falha) => {
    const fr = document.createElement("iframe"), ini = Date.now(), direto = imprimeDireto();
    // quanto esperar até soltar a tela: 45 s, ou mais se esta impressora costuma demorar ou já falhou antes (senão nunca sairia)
    const paciencia = Math.min(240, Math.max(45, 2 * Math.max(0, ...temposImp().map(([ms]) => ms)) / 1000) * (1 + (impEspera()?.n || 0)));
    fr.className = "frame-imp"; fr.setAttribute("aria-hidden", "true"); fr.tabIndex = -1;
    if (isolar) fr.setAttribute("sandbox", "allow-scripts allow-modals");
    fr.style.cssText = `position:fixed;left:-10000px;top:0;width:${papel || 210}mm;height:300mm;border:0;visibility:visible`;
    let fim = false, maiorPausa = 0, volta = Date.now();
    const pararPulso = aCada(1000, () => {
      maiorPausa = Math.max(maiorPausa, Date.now() - volta); volta = Date.now(); // mede se o painel ficou parado
      if (!direto) return; // a pessoa está escolhendo a impressora na janela: não apressa
      const seg = (Date.now() - ini) / 1000;
      avisarImpressoraPresa(seg);
      // ninguém clicou em Cancelar: só reabrindo o painel a janela presa sai da frente (não mexe se tem pedido sendo digitado)
      if (seg > paciencia && !pdv.itens.length && !pdv.editando && !$(".fundo-modal") && reabrir(`impressora presa por ${Math.round(seg)} s`)) suspenderImp();
    });
    const terminar = (erro, ms) => {
      if (fim) return; fim = true;
      pararPulso(); removeEventListener("message", ouvir); clearTimeout(tPronto); clearTimeout(tLimite);
      avisarImpressoraPresa(0);
      setTimeout(() => fr.remove(), erro ? 0 : 5000);
      const seg = Math.round((Date.now() - ini) / 1000), pausa = Math.round(maiorPausa / 1000);
      if ((direto && seg > 12) || pausa > 5) { fimImpLenta = Date.now(); registrarErro("impressão", new Error(`${erro ? erro.message : "saiu"} em ${seg} s; painel parado ${pausa} s; isolada ${isolar}; ${fichaDoComputador()}`)); }
      if (!erro && ms != null) anotarTempo(ms, auto);
      erro ? falha(erro) : ok();
    };
    const ouvir = (e) => {
      if (e.source !== fr.contentWindow || !e.data) return;
      if (e.data.imp === "pronto") { clearTimeout(tPronto); fr.contentWindow.postMessage({ imp: "imprimir", papel }, "*"); }
      if (e.data.imp !== "fim") return;
      const { ms, gerou, erro } = e.data;
      if (gerou) gravar("impSinal", 1); // neste computador dá para saber se o cupom foi montado
      if (erro) return terminar(new Error(erro));
      // Voltou sem montar o cupom: na hora (já havia outra janela de impressão aberta) ou depois de muito tempo (clicaram em Cancelar).
      // Não conta como impresso. No tempo normal de uma impressão, na dúvida, conta: melhor conferir um pedido do que sair cupom repetido.
      if (!gerou && guardado("impSinal", 0) && (ms < 150 || (direto && ms > 5000))) return terminar(new Error("cancelada"));
      if (!gerou && ms >= 150 && guardado("impSinal", 0)) registrarErro("impressão", new Error(`sem confirmação em ${ms} ms; ${fichaDoComputador()}`));
      terminar(null, ms);
    };
    const tPronto = setTimeout(() => terminar(new Error("o cupom não carregou")), 20000);
    // o Windows chega a levar 3 min para desistir de uma impressora de rede desligada
    const tLimite = setTimeout(() => terminar(new Error("a impressora não respondeu")), direto ? 5 * 60000 : 15 * 60000);
    addEventListener("message", ouvir);
    fr.srcdoc = html.replace(/<\/body>/i, () => `<script>${PROGRAMA_CUPOM}<\/script></body>`);
    document.body.appendChild(fr);
  });
}
const impNaoSaiu = (e) => ["cancelada", "a impressora não respondeu"].includes(e?.message);
const avisarImp = (e) => e.message === "cancelada" ? aviso("Impressão cancelada: não saiu no papel.", "info")
  : aviso(e.message === "a impressora não respondeu" ? "A impressora não respondeu. Confira se está ligada e tente de novo." : "Não foi possível imprimir: " + e.message, "erro");
// A logo vai dentro do cupom (guardada neste computador): não baixa a cada impressão e sai até sem internet
let logoImp = guardado("logoImp", null);
async function prepararLogo() {
  const url = loja?.logo_impressao_url;
  if (!url || logoImp?.url === url) return;
  try {
    const b = await (await buscarNet(url, {}, 5000)).blob();
    if (!/^image\//.test(b.type) || b.size > 400000) return;
    const dados = await new Promise((ok, falha) => { const l = new FileReader(); l.onload = () => ok(l.result); l.onerror = falha; l.readAsDataURL(b); });
    logoImp = { url, dados }; gravar("logoImp", logoImp);
  } catch { /* fica o endereço normal */ }
}
const srcLogo = () => (logoImp?.url === loja.logo_impressao_url && logoImp?.dados) || loja.logo_impressao_url;
// Etiquetas: uma por marmita, com o nome de quem vai comer (pedido para empresas)
function imprimirEtiquetas(p) {
  const { papel } = confImp();
  const larg = areaUtil();
  const etiquetas = (p.itens || []).flatMap((it) => Array.from({ length: it.quantidade }, () => it));
  const w = quadroImpressao(papel);
  w.document.open();
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Etiquetas #${p.numero}</title><style>
    @page { size: ${papel}mm auto; margin: 2mm; }
    body { margin: 0; width: ${larg}mm; font: 13px/1.3 Arial, Helvetica, sans-serif; color: #000; }
    .et { padding: 2mm 0 3mm; text-align: center; page-break-after: always; border-bottom: 1px dashed #000; }
    .et:last-child { page-break-after: auto; }
    .nome { font-size: 1.9em; font-weight: 900; text-transform: uppercase; word-break: break-word; }
    .prod { font-size: 1.1em; font-weight: 700; margin-top: 1mm; }
    .ad, .obs { font-size: .9em; }
    .obs { border: 1.5px solid #000; display: inline-block; padding: .3mm 1.5mm; margin-top: 1mm; font-weight: 700; }
    .rod { font-size: .85em; margin-top: 1.5mm; }
  </style></head><body>${etiquetas.map((it, k) => `<div class="et">
    <div class="nome">${esc(it.para || "—")}</div>
    <div class="prod">${esc(it.nome)}</div>
    ${(it.adicionais || []).map((a) => `<div class="ad">+ ${esc(a.nome)}</div>`).join("")}
    ${it.observacao ? `<div class="obs">⚠ ${esc(it.observacao)}</div>` : ""}
    <div class="rod">${p.empresa ? esc(p.empresa) + " · " : ""}Pedido #${p.numero} · ${k + 1}/${etiquetas.length}</div></div>`).join("")}
  </body></html>`);
  w.document.close();
  mandarParaImpressora(w).catch(avisarImp);
}

/** Imprime e só marca como impresso depois que mandou de verdade. Devolve true, false (erro) ou "presa" (a impressora não respondeu). */
async function imprimir(p, { auto = false } = {}) {
  if (!p) return false;
  try { await montarEImprimir(p, auto); marcarImpresso(p.id); return true; }
  catch (e) {
    if (!impNaoSaiu(e)) registrarErro("impressão", e); // os demorados já ficam registrados com os detalhes
    if (!auto) avisarImp(e);
    else if (impNaoSaiu(e)) { suspenderImp(); return "presa"; }
    return false;
  }
}
async function montarEImprimir(p, auto) {
  await prepararLogo();
  const { papel, vias } = confImp();
  const larg = areaUtil(); // área útil em mm
  const w = quadroImpressao(papel);
  w.document.open();
  const nomesVia = vias > 1 ? ["VIA DA COZINHA", p.tipo === "entrega" ? "VIA DO ENTREGADOR" : "VIA DO CAIXA", "3ª VIA"] : [""];
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Pedido ${p.numero}</title><style>
    @page { size: ${papel}mm auto; margin: 2mm; }
    * { box-sizing: border-box; }
    body { margin: 0; width: ${larg}mm; font: ${papel === "58" ? 12 : 13}px/1.35 Arial, Helvetica, sans-serif; color: #000; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .cupom { padding: 1mm 0 4mm; }
    .cupom + .cupom { page-break-before: always; border-top: 1px dashed #000; }
    .via { text-align: center; font-size: .8em; font-weight: 700; letter-spacing: .1em; border: 1px solid #000; padding: 1px 0; margin-bottom: 2mm; }
    .logo { display: block; margin: 0 auto 1.5mm; width: ${papel === "58" ? 34 : 44}mm; height: auto; image-rendering: pixelated; }
    .loja { text-align: center; font-weight: 700; font-size: 1.05em; text-transform: uppercase; }
    .num { text-align: center; font-size: 3em; font-weight: 900; line-height: 1; margin: 1mm 0; }
    .data { text-align: center; font-size: .9em; }
    .canal { text-align: center; font-weight: 700; border: 2px solid #000; border-radius: 3px; margin: 1.5mm 6mm 0; padding: 1px; }
    .tipo { background: #000; color: #fff; text-align: center; font-weight: 900; font-size: 1.35em; padding: 1.5mm 0; margin: 2mm 0; border-radius: 2px; }
    .prev { border: 2px solid #000; text-align: center; font-weight: 800; font-size: 1.05em; padding: 1.2mm 0; margin: 0 0 2mm; border-radius: 2px; }
    .prev b { font-size: 1.3em; }
    .bloco { border-bottom: 1px dashed #000; padding-bottom: 2mm; margin-bottom: 2mm; }
    .cli { font-size: 1.2em; font-weight: 700; }
    .end { font-size: 1.15em; font-weight: 700; margin-top: 1mm; }
    .bairro { font-size: 1.1em; font-weight: 900; text-transform: uppercase; }
    .titulo { font-weight: 900; font-size: .85em; letter-spacing: .15em; border-bottom: 2px solid #000; margin-bottom: 1mm; }
    .item { padding: 1.2mm 0; border-bottom: 1px dotted #888; }
    .item .q { font-size: 1.25em; }
    .item b { font-size: 1.05em; }
    .ad { padding-left: 5mm; font-size: .95em; }
    .obs-item { margin: 1mm 0 0 4mm; padding: .5mm 1.5mm; border: 1.5px solid #000; font-weight: 700; display: inline-block; }
    .obs { border: 2px solid #000; padding: 1.5mm; margin: 2mm 0; font-size: 1.05em; }
    .ln { display: flex; justify-content: space-between; gap: 2mm; }
    .ln span:last-child { white-space: nowrap; }
    .totais { margin-top: 2mm; }
    .totais .total { font-size: 1.45em; font-weight: 900; border-top: 2px solid #000; margin-top: 1mm; padding-top: 1mm; }
    .pag { text-align: center; font-weight: 900; font-size: 1.3em; padding: 1.5mm; margin-top: 2mm; }
    .pag small { display: block; font-size: .65em; font-weight: 600; }
    .pag.pago { border: 2px solid #000; }
    .pag.cobrar { background: #000; color: #fff; }
    .troco { text-align: center; border: 2px dashed #000; padding: 1.5mm; margin-top: 2mm; font-size: 1.05em; }
    .troco b { font-size: 1.3em; }
    .entregador { margin-top: 2mm; text-align: center; }
    .assin { text-align: center; margin-top: 1mm; }
    .assin img { width: 100%; max-height: 22mm; object-fit: contain; filter: grayscale(1) contrast(3); }
    .linha-ass { border-top: 1px solid #000; font-size: .9em; padding-top: .5mm; }
    .rodape { text-align: center; font-size: .85em; margin-top: 3mm; }
  </style></head><body>${nomesVia.slice(0, Math.max(1, vias)).map((v) => cupomHtml(p, v)).join("")}</body></html>`);
  w.document.close();
  await mandarParaImpressora(w, auto);
}

// Logo em preto e branco pontilhado (dithering), como a impressora térmica imprime
let fonteLogo = null; // imagem escolhida no computador (evita bloqueio de outro site)
async function gerarLogoTermica(src, ajuste = 0, largura = 360) {
  const img = await new Promise((ok, falha) => { const i = new Image(); i.crossOrigin = "anonymous"; i.onload = () => ok(i); i.onerror = () => falha(new Error("não consegui abrir a logo")); i.src = src; });
  const h = Math.round(img.naturalHeight * largura / img.naturalWidth);
  const c = document.createElement("canvas"); c.width = largura; c.height = h;
  const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, largura, h); x.drawImage(img, 0, 0, largura, h);
  const d = x.getImageData(0, 0, largura, h), px = d.data, g = new Float32Array(largura * h);
  for (let i = 0; i < g.length; i++) {
    // níveis: fundo claro vira branco puro (sem sujeira) e os tons médios escurecem pela curva (gama)
    const v = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];
    const n = Math.max(0, Math.min(1, (v - 35) / (222 - 35)));
    g[i] = 255 * Math.pow(n, 1.7 * Math.pow(2, ajuste / 30)); // ajuste > 0 = mais escuro
  }
  for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < largura; xx++) {
    const i = yy * largura + xx, novo = g[i] < 128 ? 0 : 255, erro = g[i] - novo; g[i] = novo;
    if (xx + 1 < largura) g[i + 1] += erro * 7 / 16;
    if (yy + 1 < h) { if (xx > 0) g[i + largura - 1] += erro * 3 / 16; g[i + largura] += erro * 5 / 16; if (xx + 1 < largura) g[i + largura + 1] += erro / 16; }
  }
  for (let i = 0; i < g.length; i++) { px[i * 4] = px[i * 4 + 1] = px[i * 4 + 2] = g[i]; px[i * 4 + 3] = 255; }
  x.putImageData(d, 0, 0);
  return new Promise((ok) => c.toBlob(ok, "image/png"));
}
async function salvarLogoTermica(blob) {
  const caminho = `loja/${Date.now()}-logo-impressao.png`;
  const up = await sb.storage.from("fotos").upload(caminho, blob, { contentType: "image/png" });
  if (up.error) throw up.error;
  const url = sb.storage.from("fotos").getPublicUrl(caminho).data.publicUrl;
  const { error } = await sb.from("loja").update({ logo_impressao_url: url }).eq("id", 1);
  if (error) throw error;
  await carregarLoja();
  return url;
}


// ----- impressão automática (configurada por aparelho) -----
const impAuto = () => { try { return localStorage.getItem("impAuto") || ""; } catch { return ""; } };
const impressos = () => { try { return new Set(JSON.parse(localStorage.getItem("impressos") || "[]")); } catch { return new Set(); } };
function marcarImpresso(id) {
  const s = impressos(); s.add(id);
  try { localStorage.setItem("impressos", JSON.stringify([...s].slice(-400))); } catch {}
}
let filaImp = [], imprimindo = false;
const LIMITE_IMP = 90 * 60000; // pedido de até 1h30 atrás ainda sai (PC desligado, sem internet)
const tentImp = new Map(); // pedido → quantas vezes já tentou
// pedido que chegou agora (cardápio, mesa, app) — com o aceite automático ele já entra "Em preparo"
const chegouAgora = (p) => p.canal !== "balcao" && (p.status === "novo" || (p.status === "preparo" && (loja?.aceitar_auto || !!p.api_pedido_id)));
let avisados = null;
function avisarChegadas() {
  const recentes = [...pedidos.values()].filter((p) => chegouAgora(p) && Date.now() - new Date(p.criado_em) < 15 * 60000);
  if (!avisados) { avisados = new Set(recentes.map((p) => p.id)); return; } // primeira carga: não toca pelos antigos
  const novos = recentes.filter((p) => !avisados.has(p.id));
  if (!novos.length) return;
  novos.forEach((p) => avisados.add(p.id));
  // sem aceite automático da loja, a campainha dos "Novos" já toca — aqui só avisa os de app que já entraram aceitos
  const avisar = loja?.aceitar_auto ? novos : novos.filter((p) => p.status !== "novo");
  if (!avisar.length) return;
  bip(); setTimeout(bip, 1200);
  for (const p of avisar) aviso(`🔔 Pedido #${p.numero} chegou${p.mesa ? " · Mesa " + p.mesa : ""} — já foi para o preparo`, "ok");
}
// Pedido que deve sair sozinho na impressora.
// Pedido de app (iFood, 99Food, aiqfome) com aceite automático da integração já entra "Em preparo" mesmo sem o aceite
// automático da loja ligado — antes esses passavam batido quando o aviso de "novo" não chegava a tempo.
function deveImprimirSozinho(p, modo) {
  if (p.canal === "balcao" || !["novo", "preparo"].includes(p.status)) return false;
  const aceitoSozinho = p.status === "preparo" && (loja?.aceitar_auto || !!p.api_pedido_id);
  return modo === "chegar" ? (p.status === "novo" || aceitoSozinho) : modo === "aceitar" ? aceitoSozinho : false;
}
function autoImprimir() {
  avisarChegadas();
  const modo = impAuto();
  if (!modo) return;
  const ja = impressos(), limite = Date.now() - LIMITE_IMP;
  for (const p of pedidos.values())
    if (deveImprimirSozinho(p, modo) && !ja.has(p.id) && new Date(p.criado_em) > limite && !filaImp.includes(p.id) && imprimindo !== p.id && (tentImp.get(p.id) || 0) < 5) filaImp.push(p.id);
  proximaImpressao();
}
// pedido que devia ter saído sozinho e não saiu (aparece no cartão)
// painel aberto pelo atalho do computador, mas a impressão automática nunca foi configurada nele
function lembrarImpressao() {
  let nunca = false; try { nunca = localStorage.getItem("impAuto") === null; } catch {}
  alerta("semimp", nunca && rodandoComoApp() && /Windows/.test(navigator.userAgent) ? `🖨 A impressão automática ainda não foi ligada neste computador. <a href="#" data-ligar-imp>Ligar agora</a>` : null, "aviso");
}
$("#faixaAlertas").addEventListener("click", (e) => { if (e.target.closest("[data-ligar-imp]")) { e.preventDefault(); configurarImpAuto(); }
  if (e.target.closest("[data-imp-agora]")) { e.preventDefault(); const x = impEspera(); if (x) gravar("impEspera", { ...x, ate: 0 }); aviso("🖨 Tentando de novo…", "info"); autoImprimir(); }
});
let jaImp = null; // lida uma vez por desenho da tela (com muitos pedidos, ler a cada cartão pesava)
function faltaImprimir(p) {
  const modo = impAuto();
  return !!modo && deveImprimirSozinho(p, modo) && Date.now() - new Date(p.criado_em) > 90000 && !(jaImp || impressos()).has(p.id);
}
// Dois painéis abertos no mesmo computador: só um imprime cada pedido
async function comTrava(id, f) {
  if (!navigator.locks) return f();
  return navigator.locks.request("imprimir-" + id, { ifAvailable: true }, (trava) => trava ? f() : true);
}
// A fila nunca trava: aconteça o que acontecer com um pedido, o próximo sai
async function proximaImpressao() {
  if (impEspera()) { // passou a hora e não sobrou nada para imprimir: tira o aviso
    if (!impSuspensa() && !filaImp.length && !imprimindo) { gravar("impEspera", null); alerta("impfila", null); } else mostrarEsperaImp();
  }
  if (imprimindo || !filaImp.length || impSuspensa()) return;
  const id = filaImp.shift(), p = pedidos.get(id);
  if (!p || impressos().has(id) || p.status === "cancelado") return proximaImpressao();
  imprimindo = id;
  try {
    const ok = await comTrava(id, async () => { if (impressos().has(id)) return true; const r = await imprimir(p, { auto: true }); if (r === true) await dormir(600); return r; });
    if (ok === "presa") { if (!filaImp.includes(id)) filaImp.unshift(id); mostrarEsperaImp(); } // continua na vez dele
    else if (!ok) {
      const n = (tentImp.get(id) || 0) + 1; tentImp.set(id, n);
      if (n >= 5) { alerta("impressao", `🖨 <b>O pedido #${esc(p.numero)} não saiu na impressora.</b> Confira a impressora e toque em Imprimir no pedido.`); bip(); }
      else setTimeout(autoImprimir, 5000 * n);
    } else { tentImp.delete(id); alerta("impressao", null); }
  } catch (e) { registrarErro("fila de impressão", e); }
  await dormir(300); // as impressões já saem uma por vez (vezImp)
  imprimindo = false;
  proximaImpressao();
}
async function configurarImpAuto() {
  const r = await formulario({ titulo: "Impressão", texto: "Vale só para este aparelho (o computador ligado na impressora).", campos: [
    { nome: "modo", rotulo: "Imprimir sozinho", tipo: "select", valor: impAuto(), opcoes: [["", "Desligada"], ["chegar", "Assim que o pedido chegar"], ["aceitar", "Quando eu aceitar o pedido"]],
      dica: "Para sair direto na impressora (sem a tela de imprimir), abra o painel pelo atalho \"Painel Marmitaria\" da área de trabalho e deixe a térmica como impressora padrão do Windows." },
    { nome: "papel", rotulo: "Largura do papel", tipo: "select", valor: confImp().papel, opcoes: [["80", "80 mm (mais comum)"], ["58", "58 mm (bobina pequena)"]] },
    { nome: "vias", rotulo: "Quantas vias", tipo: "select", valor: String(confImp().vias), opcoes: [["1", "1 via"], ["2", "2 vias (cozinha + entregador/caixa)"]] },
    { nome: "recuo", rotulo: "Folga na direita (se cortar o número da direita, aumente)", tipo: "select", valor: confImp().recuo,
      opcoes: [["0", "Nenhuma"], ["2", "Pequena (2 mm)"], ["4", "Média (4 mm)"], ["6", "Normal (6 mm)"], ["8", "Grande (8 mm)"], ["10", "Bem grande (10 mm)"], ["14", "Máxima (14 mm)"]] }],
    botao: "Salvar", extra: "teste" });
  if (!r) return;
  try { localStorage.setItem("impAuto", r.modo); localStorage.setItem("impPapel", r.papel); localStorage.setItem("impVias", r.vias); localStorage.setItem("impRecuo", r.recuo); } catch {}
  lembrarImpressao();
  if (r.modo) [...pedidos.values()].forEach((p) => marcarImpresso(p.id)); // não reimprime os que já estão na tela
  aviso("Impressão configurada", "ok");
  const ex = [...pedidos.values()].sort((a, b) => b.criado_em.localeCompare(a.criado_em))[0];
  if (ex && await confirmar("Imprimir um teste?", `Vou imprimir o pedido #${ex.numero} para você ver como fica.`, { botao: "🖨 Imprimir teste", cancelar: "Agora não" })) imprimir(ex);
  telaPedidos();
}
async function editarTempo() {
  const r = await formulario({ titulo: "Tempo mostrado no cardápio", texto: "Mude na hora do movimento para o cliente saber quanto vai esperar.", campos: [
    { nome: "tempo_entrega", rotulo: "Entrega", valor: loja.tempo_entrega, sugestoes: ["30–40 min", "40–60 min", "50–70 min", "60–90 min"] },
    { nome: "tempo_retirada", rotulo: "Retirada", valor: loja.tempo_retirada, sugestoes: ["15–20 min", "20–30 min", "30–40 min"] }], botao: "Salvar" });
  if (!r) return;
  const { error } = await sb.from("loja").update({ tempo_entrega: r.tempo_entrega.trim() || loja.tempo_entrega, tempo_retirada: r.tempo_retirada.trim() || loja.tempo_retirada }).eq("id", 1);
  if (error) return aviso(error.message, "erro");
  await carregarLoja(); aviso("Tempo atualizado", "ok"); telaPedidos();
}

// ======================================================================
// PDV — pedido de balcão / telefone
// ======================================================================
const pdv = { itens: [], tipo: "retirada", pag: "cartao_entrega", cat: "", busca: "", cliente: {}, origem: "balcao" };
let cardapioCache = null;
async function carregarCardapio(forcar = false) {
  if (cardapioCache && !forcar) return cardapioCache;
  if (!cardapioCache && !forcar) { try { const c = JSON.parse(localStorage.getItem("cacheCardapioPainel")); if (c?.prods) { cardapioCache = c; carregarCardapio(true); return c; } } catch {} }
  const [c, p, g, o, b] = await Promise.all([
    sb.from("categorias").select("*").order("ordem").order("nome"),
    sb.from("produtos").select("*").order("ordem").order("nome"),
    sb.from("grupos_adicionais").select("*").order("ordem"),
    sb.from("opcoes_adicionais").select("*").order("ordem").order("nome"),
    sb.from("bairros").select("*").order("nome"),
  ]);
  if (c.error || p.error) return cardapioCache;
  cardapioCache = { cats: c.data || [], prods: p.data || [], grupos: g.data || [], opcoes: o.data || [], bairros: b.data || [] };
  try { localStorage.setItem("cacheCardapioPainel", JSON.stringify(cardapioCache)); } catch {}
  return cardapioCache;
}

// índice de clientes (telefone → últimos dados) para autopreencher no PDV
let indiceClientes = null, maisVendidos = [];
async function carregarIndiceClientes(forcar = false) {
  if (indiceClientes && !forcar) return indiceClientes;
  const { data } = await sb.from("pedidos").select("cliente_nome,cliente_telefone,tipo,endereco,bairro,itens,criado_em,status")
    .neq("status", "cancelado").order("criado_em", { ascending: false }).limit(1500);
  const idx = new Map(), cont = new Map();
  for (const p of data || []) {
    for (const it of p.itens || []) cont.set(it.produto_id, (cont.get(it.produto_id) || 0) + it.quantidade);
    if (!p.cliente_telefone) continue;
    const ja = idx.get(p.cliente_telefone);
    if (ja) { if (!ja.end && p.endereco) { ja.end = p.endereco; ja.bairro = p.bairro; } continue; } // guarda o último endereço que ele usou
    idx.set(p.cliente_telefone, { tel: p.cliente_telefone, nome: p.cliente_nome, end: p.endereco, bairro: p.bairro, tipo: p.tipo, itens: p.itens || [], quando: p.criado_em });
  }
  maisVendidos = [...cont.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id).slice(0, 12);
  try { // clientes cadastrados/importados que ainda não pediram pelo sistema novo
    const cads = await buscarTodos(() => sb.from("clientes").select("telefone,nome,endereco,bairro,ultima_compra_antes,criado_em").order("id"));
    for (const c of cads) {
      if (c.telefone && idx.has(c.telefone)) continue;
      idx.set(c.telefone || "n:" + c.nome, { tel: c.telefone || "", nome: c.nome, end: c.endereco, bairro: c.bairro, tipo: c.endereco ? "entrega" : "retirada", itens: [], quando: c.ultima_compra_antes || c.criado_em });
    }
  } catch { /* tabela ainda não existe */ }
  return indiceClientes = idx;
}

async function telaPdv() {
  const cd = await carregarCardapio();
  carregarEspeciais().then(() => { if (aba === "pdv") desenharCarrinho(); });
  carregarCardapio(true).then((n) => { if (aba === "pdv") Object.assign(cd, n); });
  carregarIndiceClientes().then(() => { if (aba === "pdv") desenharProdutos(); });
  const bairrosAtivos = () => cd.bairros.filter((b) => b.ativo);
  const linha = (i) => {
    const p = cd.prods.find((x) => x.id === i.produto_id);
    const ads = i.adicionais.map((a) => ({ ...a, o: cd.opcoes.find((o) => o.id === a.opcao_id) })).filter((a) => a.o);
    return { p, ads, total: (precoEfetivo(p) + ads.reduce((s, a) => s + a.quantidade * num(a.o.preco), 0)) * i.quantidade };
  };
  const ehApp = () => APPS_DELIVERY.includes(pdv.origem);
  const subtotal = () => pdv.itens.reduce((s, i) => s + linha(i).total, 0);
  const especialPdv = () => especialDe(pdv.cliente.tel);
  const taxaManual = () => { const v = String(pdv.cliente.taxaManual ?? "").trim().replace(",", "."); return v !== "" && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : null; };
  const taxaAuto = () => {
    if (pdv.tipo !== "entrega") return 0;
    const ce = especialPdv();
    if (ce && ce.taxa_entrega != null) return num(ce.taxa_entrega);
    const bs = bairrosAtivos(), b = bs.find((x) => x.id === pdv.cliente.bairro_id);
    return bs.length ? (b ? taxaDoBairro(loja, b) ?? lojaUltimaFaixa() : 0) : num(loja.taxa_entrega);
  };
  const taxa = () => pdv.tipo !== "entrega" ? 0 : taxaManual() ?? taxaAuto();
  const total = () => ehApp() && pdv.cliente.totalApp ? (Number(String(pdv.cliente.totalApp).replace(",", ".")) || 0) : subtotal() + taxa();
  const qtdNoPedido = (id) => pdv.itens.filter((i) => i.produto_id === id).reduce((s, i) => s + i.quantidade, 0);
  const impAoLancar = () => { try { return localStorage.getItem("pdvImprimir") === "1"; } catch { return false; } };

  C().innerHTML = `<div id="telaPdv">
    <div class="topo-pag">${botaoMenu()}<h1>Lançar pedido</h1><span class="muted atalhos">Atalhos: <kbd>/</kbd> buscar · <kbd>Enter</kbd> adiciona o 1º · <kbd>Ctrl</kbd>+<kbd>Enter</kbd> lança</span></div>
    <div class="pdv">
      <div class="caixa coluna-prod">
        <div class="busca-pdv"><input class="campo" id="pBusca" placeholder="🔎 Buscar produto (atalho: /)" autocomplete="off" value="${esc(pdv.busca)}"><button class="btn sec peq" id="pBuscaLimpa" title="Limpar">×</button></div>
        <div class="chips" id="pCats"></div>
        <div class="grade-prod" id="pProds"></div>
      </div>
      <div class="caixa carrinho-pdv" id="pCarrinho"></div>
    </div>
    <button class="btn barra-pdv" id="pBarra"></button></div>`;

  function desenharProdutos() {
    const termo = pdv.busca.trim().toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
    $("#pCats").innerHTML = [...(maisVendidos.length ? [["top", "⭐ Mais vendidos"]] : []), ...cd.cats.filter((c) => cd.prods.some((p) => p.ativo && doDia(p) && p.categoria_id === c.id)).map((c) => [c.id, c.nome]), ["", "Todos"]]
      .map(([v, t]) => `<button data-cat="${v}" class="${pdv.cat === v ? "ativo" : ""}">${esc(t)}</button>`).join("");
    let prods = cd.prods.filter((p) => p.ativo && doDia(p)); // cardápio do dia
    if (termo) prods = prods.filter((p) => p.nome.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").includes(termo));
    else if (pdv.cat === "top") prods = maisVendidos.map((id) => prods.find((p) => p.id === id)).filter(Boolean);
    else if (pdv.cat) prods = prods.filter((p) => p.categoria_id === pdv.cat);
    $("#pProds").innerHTML = prods.map((p, k) => {
      const q = qtdNoPedido(p.id), ap = precoEfetivo(p) === 0 ? precoAPartir(p, cd.grupos, cd.opcoes) : 0;
      return `<button data-p="${p.id}" class="${q ? "no-pedido" : ""} ${termo && k === 0 ? "primeiro" : ""}" ${p.esgotado ? "disabled" : ""}>
        ${q ? `<span class="qtd-badge">${q}</span>` : ""}
        <div class="img" ${p.foto_url ? `data-bg="${esc(p.foto_url)}"` : ""}>${p.foto_url ? "" : "🍽️"}</div><b>${esc(p.nome)}</b>
        <span class="preco-p">${p.esgotado ? "Esgotado" : ap > 0 ? "a partir de " + brl(ap) : brl(precoEfetivo(p))}</span>
        ${cd.grupos.some((g) => g.produto_id === p.id) ? `<span class="tem-op">opções</span>` : ""}</button>`;
    }).join("") || `<p class="vazio">Nenhum produto${termo ? " com esse nome" : ""}</p>`;
    carregarImagens($("#pProds"));
  }

  function desenharCarrinho() {
    const app = ehApp(), sub = subtotal(), tx = taxa(), tot = total();
    const formasPag = app ? [["pago_app", "✓ Pago no app"], ["cartao_entrega", "💳 Cartão"], ["dinheiro", "💵 Dinheiro"]]
      : [["cartao_entrega", "💳 Cartão"], ["pix_entrega", "💠 Pix"], ["dinheiro", "💵 Dinheiro"], ...(especialPdv()?.permite_fiado === false ? [] : [["fiado", "📝 Fiado"]]), ["caixa", "⏳ Não pagou"]];
    const ce = especialPdv(), devendo = fiadoDe(pdv.cliente.tel);
    if (!formasPag.some(([v]) => v === pdv.pag)) pdv.pag = formasPag[0][0];
    const tipos = [["retirada", "🏪 Retirada"], ["entrega", "🛵 Entrega"], ...(app ? [] : [["local", "🍽️ Comer no local"], ["mesa", "🪑 Mesa"]])];
    if (!tipos.some(([v]) => v === pdv.tipo)) pdv.tipo = "retirada";
    const n = pdv.itens.reduce((s, i) => s + i.quantidade, 0);
    const troco = pdv.pag === "dinheiro" && pdv.cliente.troco ? Number(String(pdv.cliente.troco).replace(",", ".")) - tot : null;
    const ed = pdv.editando;
    $("#pCarrinho").innerHTML = `
      ${ed ? `<div class="editando-pdv">✏️ Editando o pedido <b>#${ed.numero}</b> <button class="link" id="pCancelaEdicao">cancelar edição</button></div>` : ""}
      <div class="cab-carrinho"><h2>${ed ? "Pedido #" + ed.numero : "Pedido"} ${n ? `<span class="badge">${n} ${n === 1 ? "item" : "itens"}</span>` : ""}</h2><button class="btn sec peq fechar-movel" id="pFecharMovel">Voltar aos produtos</button></div>
      <div class="chips origem">${["balcao", ...APPS_DELIVERY].map((o) => `<button data-origem="${o}" class="${pdv.origem === o ? "ativo" : ""}"
        style="${pdv.origem === o ? `background:${CANAIS[o].fundo};color:${CANAIS[o].texto};border-color:${CANAIS[o].fundo}` : ""}">${CANAIS[o].curto}</button>`).join("")}</div>
      ${app ? `<div class="grade2"><div><label class="rot">Nº no ${CANAIS[pdv.origem].curto}</label><input class="campo" data-f="ext" value="${esc(pdv.cliente.ext || "")}" placeholder="ex.: 4821"></div>
        <div><label class="rot">Valor no app <span class="muted">(opcional)</span></label><input class="campo" data-f="totalApp" data-redesenha inputmode="decimal" value="${esc(pdv.cliente.totalApp || "")}" placeholder="${brl(sub + tx).replace("R$", "").trim()}"></div></div>` : ""}
      <div class="itens-pdv">${pdv.itens.length ? pdv.itens.map((i, k) => { const l = linha(i); return `<div class="item-c"><div><b>${i.quantidade}x ${esc(l.p.nome)}</b>
        ${l.ads.map((a) => `<small>+ ${a.quantidade > 1 ? a.quantidade + "x " : ""}${esc(a.o.nome)}</small>`).join("")}${i.observacao ? `<small>📝 ${esc(i.observacao)}</small>` : ""}</div>
        <div class="dir">${brl(l.total)}<span class="qtd"><button data-menos="${k}" aria-label="Menos">${i.quantidade === 1 ? "🗑" : "−"}</button><button data-mais="${k}" aria-label="Mais">+</button></span></div></div>`; }).join("")
        : `<p class="vazio">Toque nos produtos para adicionar</p>`}</div>
      <div class="grade2"><div><label class="rot">Nome</label><input class="campo" data-f="nome" id="pNome" value="${esc(pdv.cliente.nome || "")}" placeholder="digite o nome: busca o cliente" autocomplete="off"></div>
        <div><label class="rot">WhatsApp</label><input class="campo" data-f="tel" id="pTel" inputmode="tel" autocomplete="off" value="${esc(pdv.cliente.tel || "")}" placeholder="busca cliente"></div></div>
      <div id="pSugCli"></div>
      ${ce ? `<div class="especial-pdv">⭐ <b>Cliente especial</b>${ce.taxa_entrega != null ? ` · entrega <b>${brl(ce.taxa_entrega)}</b>` : ""}${devendo ? ` · deve <b>${brl(devendo)}</b> no fiado` : ""}${ce.obs ? `<br><small>${esc(ce.obs)}</small>` : ""}</div>`
        : devendo ? `<div class="especial-pdv">📝 Deve <b>${brl(devendo)}</b> no fiado</div>` : ""}
      <div class="seg ${tipos.length === 4 ? "quatro" : "tres"}">${tipos.map(([v, t]) => `<button data-tipo="${v}" class="${pdv.tipo === v ? "ativo" : ""}">${t}</button>`).join("")}</div>
      ${pdv.tipo === "mesa" ? `<label class="rot">Número da mesa</label><input class="campo curto" data-f="mesa" inputmode="numeric" value="${esc(pdv.cliente.mesa || "")}">` : ""}
      ${pdv.tipo === "entrega" ? `<label class="rot">Endereço</label><div class="auto"><input class="campo" data-f="end" id="pEnd" autocomplete="off" value="${esc(pdv.cliente.end || "")}" placeholder="digite a rua → escolha → número">
          <div id="pRuaLista" class="lista-bairros"></div></div>
        ${bairrosAtivos().length ? `<label class="rot">Bairro</label><input class="campo" id="pBairroBusca" placeholder="🔎 digite o bairro (ou escolha a rua acima)" autocomplete="off" value="${esc(cd.bairros.find((b) => b.id === pdv.cliente.bairro_id)?.nome || "")}">
          <div id="pBairroLista" class="lista-bairros"></div>` : ""}` : ""}
      <label class="rot">Pagamento</label>
      <div class="seg">${formasPag.map(([v, t]) => `<button data-pag="${v}" class="${pdv.pag === v ? "ativo" : ""}">${t}</button>`).join("")}</div>
      ${pdv.pag === "caixa" ? `<p class="muted" style="margin:.3rem 0 0">O pedido fica marcado <b>⏳ não pagou ainda</b>. Quando o cliente pagar, clique em <b>💰 Receber</b> no pedido.</p>` : ""}
      ${pdv.pag === "pix_entrega" ? `<p class="muted" style="margin:.3rem 0 0">Ao lançar, aparece o <b>QR Code do Pix</b> com o valor${pdv.cliente.tel ? " e o código vai sozinho no WhatsApp do cliente" : ""}.</p>` : ""}
      ${pdv.pag === "fiado" && ed?.fiado && !pdv.assinatura ? `<div class="fiado-pdv"><p class="muted" style="margin:0 0 .4rem">✓ Vale a assinatura que o cliente já fez neste pedido.</p><button class="btn sec peq" id="pAssinar">✍ Assinar de novo</button></div>` : ""}
      ${pdv.pag === "fiado" && !(ed?.fiado && !pdv.assinatura) ? `<div class="fiado-pdv">${pdv.assinatura ? `<img src="${pdv.assinatura}" alt="Assinatura"><button class="btn sec peq" id="pAssinar">✍ Assinar de novo</button>`
        : `<p class="muted" style="margin:0 0 .4rem">O cliente assina na tela (dedo ou mouse). Precisa do WhatsApp e do nome.</p><button class="btn peq" id="pAssinar">✍ Coletar assinatura</button>`}</div>` : ""}
      ${pdv.pag === "dinheiro" ? `<label class="rot">Troco para</label><div class="troco"><input class="campo curto" data-f="troco" data-redesenha inputmode="decimal" value="${esc(pdv.cliente.troco || "")}">
        ${[20, 50, 100, 200].filter((v) => v > tot).slice(0, 3).map((v) => `<button class="btn sec peq" data-troco="${v}">${v}</button>`).join("")}<button class="btn sec peq" data-troco="">sem troco</button></div>
        ${troco != null && troco >= 0 ? `<div class="troco-info">Devolver <b>${brl(troco)}</b></div>` : ""}` : ""}
      <label class="rot">Observação</label><input class="campo" data-f="obs" value="${esc(pdv.cliente.obs || "")}">
      <div class="totais">
        <div><span>Subtotal</span><span>${brl(sub)}</span></div>
        ${pdv.tipo === "entrega" ? `<div class="linha-taxa"><span>Entrega ${taxaManual() != null ? `<button class="link" id="pTaxaAuto" title="Voltar para a taxa do bairro">↺ automática (${brl(taxaAuto())})</button>` : `<small class="muted">✏️ dá para mudar</small>`}</span>
          <span class="taxa-edit">R$ <input class="campo" id="pTaxa" data-f="taxaManual" data-redesenha inputmode="decimal" value="${esc(pdv.cliente.taxaManual ?? "")}" placeholder="${tx.toFixed(2).replace(".", ",")}"></span></div>` : ""}
        <div class="total"><span>Total</span><span id="pTotalV">${brl(tot)}${app && pdv.cliente.totalApp ? " <small class='muted'>(app)</small>" : ""}</span></div>
      </div>
      <div class="erro" id="pErro"></div>
      <button class="btn bloco ok grande" id="pFinalizar" ${pdv.itens.length ? "" : "disabled"}>${ed ? "Salvar alterações" : "Lançar pedido"} · ${brl(tot)}</button>
      <div class="rodape-pdv"><label class="check" style="margin:0"><input type="checkbox" id="pImp" ${impAoLancar() ? "checked" : ""}> 🖨 imprimir ao lançar</label>
        ${!ed && (pdv.itens.length || pdv.cliente.nome || pdv.cliente.tel) ? `<button class="link" id="pLimpar">Limpar tudo</button>` : ""}</div>`;
    $("#pBarra").innerHTML = `<span>🧾 Ver pedido${n ? ` (${n})` : ""}</span><span>${brl(tot)}</span>`;
    $("#pBarra").classList.toggle("oculto", !n);
    sugerirCliente();
    desenharBairros();
  }

  function desenharBairros() {
    const box = $("#pBairroLista"), inp = $("#pBairroBusca"); if (!box || !inp) return;
    const sel = cd.bairros.find((b) => b.id === pdv.cliente.bairro_id);
    const t = inp.value.trim().toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
    if (sel && inp.value === sel.nome) { const tx = taxaDoBairro(loja, sel); box.innerHTML = `<div class="bairro-ok">✓ ${esc(sel.nome)} · ${tx == null ? "fora da área" : brl(tx)}${sel.distancia_km != null ? ` · ${kmBonito(sel.distancia_km)}` : ""}</div>`; return; }
    if (!t) { box.innerHTML = ""; return; }
    const ls = bairrosAtivos().filter((b) => b.nome.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").includes(t)).slice(0, 6);
    box.innerHTML = ls.map((b) => { const tx = taxaDoBairro(loja, b); return `<button data-bairro="${b.id}">${esc(b.nome)} <span class="muted">${tx == null ? "fora da área" : brl(tx)}</span></button>`; }).join("") || `<div class="muted" style="padding:.3rem">Nenhum bairro</div>`;
  }

  let ruasAchadas = [], ruasCidade = null;
  carregarRuas().then((l) => { ruasCidade = l; });
  function sugerirRua(v) {
    const box = $("#pRuaLista"); if (!box) return;
    ruasAchadas = v.includes(",") ? [] : buscarRuas(ruasCidade, v, bairrosAtivos(), 6);
    box.innerHTML = ruasAchadas.map((r, k) => { const tx = taxaDoBairro(loja, r.bairro);
      return `<button data-rua="${k}">${esc(r.nome)} <span class="muted">${esc(r.bairro.nome)}${r.faixa ? " · " + esc(r.faixa) : ""} · ${tx == null ? "fora" : brl(tx)}</span></button>`; }).join("");
  }

  function sugerirCliente() {
    const box = $("#pSugCli"); if (!box) return;
    if (!indiceClientes) { box.innerHTML = ""; return; }
    const tel = String(pdv.cliente.tel || "").replace(/\D/g, "");
    const sem = (t) => String(t || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
    const nome = sem(pdv.cliente.nome);
    let cands = [];
    if (tel.length >= 8) { const c = [...indiceClientes.values()].find((x) => x.tel.endsWith(tel) || x.tel === tel); if (c) cands = [c]; }
    else if (nome.length >= 3) { // busca pelo nome: quem começa com o que foi digitado vem primeiro
      cands = [...indiceClientes.values()].filter((x) => sem(x.nome).includes(nome))
        .sort((a, b) => (sem(b.nome).startsWith(nome) - sem(a.nome).startsWith(nome)) || (new Date(b.quando) - new Date(a.quando))).slice(0, 4);
    }
    cands = cands.filter((c) => !((pdv.cliente.tel || "") === c.tel && pdv.cliente.nome === c.nome));
    if (!cands.length) { box.innerHTML = ""; return; }
    box.innerHTML = cands.map((c, k) => `<div class="sug-cli"><div><b>${esc(c.nome)}</b> <span class="muted" style="font-size:.8rem">${c.tel ? esc(foneBonito(c.tel)) : "sem telefone"}</span><small>${c.end ? "📍 " + esc(c.end) + (c.bairro ? " · " + esc(c.bairro) : "") : "retirada"}${c.quando ? " · último " + dataBR(c.quando) : ""}</small></div>
      <div class="acs"><button class="btn peq" data-usar-cli="${k}">Usar</button>${c.itens.length ? `<button class="btn sec peq" data-repetir-cli="${k}" title="Repetir o último pedido">↻</button>` : ""}</div></div>`).join("");
    const usar = (c) => {
      Object.assign(pdv.cliente, { tel: c.tel || pdv.cliente.tel, nome: c.nome, end: c.end || pdv.cliente.end });
      const b = c.bairro && cd.bairros.find((x) => sem(x.nome) === sem(c.bairro) && x.ativo);
      if (c.end && !ehApp() && pdv.tipo !== "mesa") pdv.tipo = "entrega";
      if (b) pdv.cliente.bairro_id = b.id;
      pdv.assinatura = null;
    };
    box.querySelectorAll("[data-usar-cli]").forEach((bt) => bt.onclick = () => { usar(cands[bt.dataset.usarCli]); desenharCarrinho(); setTimeout(() => $("#pEnd")?.focus(), 0); });
    box.querySelectorAll("[data-repetir-cli]").forEach((bt) => bt.onclick = () => {
      const c = cands[bt.dataset.repetirCli];
      usar(c);
      const validos = c.itens.filter((it) => cd.prods.some((p) => p.id === it.produto_id && p.ativo && !p.esgotado));
      pdv.itens.push(...validos.map((it) => ({ produto_id: it.produto_id, quantidade: it.quantidade, observacao: it.observacao || "",
        adicionais: (it.adicionais || []).map((a) => {
          const o = cd.opcoes.find((x) => x.nome === a.nome && !x.esgotado && cd.grupos.some((g) => g.id === x.grupo_id && g.produto_id === it.produto_id && g.nome === a.grupo));
          return o ? { opcao_id: o.id, quantidade: a.quantidade } : null; }).filter(Boolean) })));
      if (validos.length < c.itens.length) aviso("Alguns itens do último pedido não estão disponíveis", "info");
      desenharCarrinho(); desenharProdutos();
    });
  }

  function adicionar(id) {
    const p = cd.prods.find((x) => x.id === id); if (!p || p.esgotado) return;
    if (precoEfetivo(p) <= 0 && !cd.grupos.some((g) => g.produto_id === p.id)) return aviso(`"${p.nome}" ainda está sem preço. Defina o preço em Cardápio → ✏️ ${p.nome}.`, "erro");
    const gs = cd.grupos.filter((g) => g.produto_id === p.id);
    const feito = () => { desenharCarrinho(); desenharProdutos(); const b = C().querySelector(`[data-p="${id}"]`); b?.classList.add("pulo"); };
    if (!gs.length) { const ex = pdv.itens.find((i) => i.produto_id === p.id && !i.adicionais.length && !i.observacao); if (ex) ex.quantidade++; else pdv.itens.push({ produto_id: p.id, quantidade: 1, adicionais: [], observacao: "" }); feito(); return; }
    escolherAdicionais(p, gs, cd.opcoes, (item) => { pdv.itens.push(item); feito(); });
  }

  async function lancar() {
    if (!pdv.itens.length) return;
    const btn = $("#pFinalizar"); if (btn.disabled) return;
    const app = ehApp();
    if (pdv.tipo === "entrega" && bairrosAtivos().length && !pdv.cliente.bairro_id && taxaManual() == null) return $("#pErro").textContent = "Escolha o bairro da entrega.";
    if (pdv.tipo === "mesa" && !String(pdv.cliente.mesa || "").trim()) return $("#pErro").textContent = "Informe o número da mesa.";
    if (pdv.pag === "fiado") {
      const tel = String(pdv.cliente.tel || "").replace(/\D/g, "");
      if (tel.length < 10) return $("#pErro").textContent = "Para fiado, informe o WhatsApp do cliente (com DDD).";
      if (!String(pdv.cliente.nome || "").trim()) return $("#pErro").textContent = "Para fiado, informe o nome do cliente.";
      const ce = especialPdv(), dev = fiadoDe(tel);
      if (ce?.limite_fiado != null && dev + total() > num(ce.limite_fiado) + 0.001
        && !(await confirmar("Passa do limite do fiado", `${esc(pdv.cliente.nome)} já deve ${brl(dev)}. Com este pedido fica ${brl(dev + total())} (limite ${brl(ce.limite_fiado)}).`, { botao: "Lançar assim mesmo", cancelar: "Voltar" }))) return;
      if (!pdv.assinatura && !pdv.editando?.fiado) { pdv.assinatura = await pedirAssinatura(pdv.cliente.nome, total()); desenharCarrinho(); if (!pdv.assinatura) return; }
    }
    if (app && !pdv.cliente.ext && !(await confirmar("Lançar sem o número do pedido?", `Com o número do ${CANAIS[pdv.origem].curto} fica fácil achar o pedido depois e o sistema impede lançar duas vezes.`, { botao: "Lançar assim mesmo", cancelar: "Voltar" }))) return;
    const editando = pdv.editando;
    btn.disabled = true; btn.textContent = editando ? "Salvando…" : "Lançando…";
    const corpo = { ...(editando ? { editar_id: editando.id } : {}), canal: "balcao", cliente_nome: pdv.cliente.nome || "Balcão", cliente_telefone: pdv.cliente.tel || "", tipo: pdv.tipo, mesa: pdv.cliente.mesa || "",
      endereco: pdv.cliente.end || "", bairro_id: pdv.cliente.bairro_id || null, pagamento: pdv.pag, troco_para: pdv.cliente.troco ? String(pdv.cliente.troco).replace(",", ".") : null,
      observacao: pdv.cliente.obs || "", itens: pdv.itens, origem: pdv.origem, id_externo: pdv.cliente.ext || "", total_app: app ? (pdv.cliente.totalApp || null) : null,
      taxa_manual: pdv.tipo === "entrega" && taxaManual() != null ? taxaManual() : null,
      ...(pdv.pag === "fiado" && pdv.assinatura ? { assinatura: pdv.assinatura } : {}) };
    try {
      // mesma chave enquanto for o mesmo pedido: se a resposta se perdeu e a pessoa clicar de novo, não lança duas vezes
      const igual = JSON.stringify(corpo);
      if (!editando) { if (pdv.chaveDe !== igual) { pdv.chave = novoId(); pdv.chaveDe = igual; } corpo.chave_envio = pdv.chave; }
      const r = await chamarFuncao("criar-pedido", corpo, 30000);
      const res = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(res.erro || "Erro ao lançar o pedido.");
      pdv.chave = pdv.chaveDe = null;
      pdv.itens = []; pdv.cliente = {}; pdv.busca = ""; pdv.assinatura = null; pdv.editando = null; if (["mesa", "local"].includes(pdv.tipo)) pdv.tipo = "retirada";
      if (pdv.origem !== "balcao") { pdv.origem = "balcao"; pdv.pag = "cartao_entrega"; }
      if (corpo.pagamento === "fiado") carregarEspeciais(true);
      // a pessoa pode já ter saído desta tela enquanto o pedido era gravado: ele imprime e avisa do mesmo jeito
      if ($("#pBusca")) { $("#pBusca").value = ""; desenharCarrinho(); desenharProdutos(); $("#pBusca").focus(); }
      document.body.classList.remove("pdv-carrinho-aberto");
      const buscarPedido = async () => { await carregarPedidos(); let p = pedidos.get(res.id);
        if (!p) { const { data } = await sb.from("pedidos").select("*").eq("id", res.id).maybeSingle(); p = data; } return p; };
      buscarPedido().then((novo) => {
        if (editando) {
          pdv.pag = "cartao_entrega"; if (aba === "pdv") location.hash = "pedidos";
          avisoAcao(`Pedido #${res.numero} atualizado ✓`, novo ? "🖨 Imprimir de novo" : null, () => imprimir(novo));
          if (novo?.pagamento === "pix_entrega" && novo.pagamento_status !== "pago" && Math.abs(num(novo.total) - editando.total) > 0.009) mostrarPix(novo, { enviar: true });
          return;
        }
        if (novo && impAoLancar()) imprimir(novo);
        avisoAcao(`Pedido #${res.numero} lançado ✓`, novo && !impAoLancar() ? "🖨 Imprimir" : null, () => imprimir(novo));
        if (novo && corpo.pagamento === "pix_entrega") mostrarPix(novo, { enviar: true });
      });
      carregarIndiceClientes(true);
    } catch (e) { if ($("#pErro")) $("#pErro").textContent = erroClaro(e); else aviso("O pedido NÃO foi lançado: " + erroClaro(e), "erro"); btn.disabled = false; btn.textContent = editando ? "Salvar alterações" : "Lançar pedido"; }
  }

  // eventos (delegados: a tela não é redesenhada a cada tecla)
  const raiz = $("#telaPdv");
  raiz.addEventListener("click", (e) => {
    const t = e.target.closest("button,[data-bairro]"); if (!t) return;
    if (t.dataset.p) return adicionar(t.dataset.p);
    if (t.dataset.cat !== undefined) { pdv.cat = t.dataset.cat; pdv.busca = ""; $("#pBusca").value = ""; return desenharProdutos(); }
    if (t.dataset.tipo) { pdv.tipo = t.dataset.tipo; return desenharCarrinho(); }
    if (t.dataset.pag) { pdv.pag = t.dataset.pag; return desenharCarrinho(); }
    if (t.dataset.origem) { if (pdv.editando && (pdv.origem === "balcao") !== (t.dataset.origem === "balcao")) return aviso("Na edição não dá para trocar entre balcão e app.", "erro"); pdv.origem = t.dataset.origem; pdv.pag = APPS_DELIVERY.includes(pdv.origem) ? "pago_app" : "cartao_entrega"; return desenharCarrinho(); }
    if (t.dataset.menos !== undefined) { const i = pdv.itens[t.dataset.menos]; if (--i.quantidade <= 0) pdv.itens.splice(t.dataset.menos, 1); desenharCarrinho(); return desenharProdutos(); }
    if (t.dataset.mais !== undefined) { pdv.itens[t.dataset.mais].quantidade++; desenharCarrinho(); return desenharProdutos(); }
    if (t.dataset.troco !== undefined) { pdv.cliente.troco = t.dataset.troco; return desenharCarrinho(); }
    if (t.dataset.bairro) { pdv.cliente.bairro_id = t.dataset.bairro; return desenharCarrinho(); }
    if (t.dataset.rua !== undefined) {
      const r = ruasAchadas[t.dataset.rua];
      pdv.cliente.end = r.nome + ", ";
      if (taxaDoBairro(loja, r.bairro) != null) pdv.cliente.bairro_id = r.bairro.id;
      desenharCarrinho(); const i = $("#pEnd"); i.focus(); i.setSelectionRange(i.value.length, i.value.length); return;
    }
    if (t.id === "pFinalizar") return lancar();
    if (t.id === "pTaxaAuto") { pdv.cliente.taxaManual = ""; return desenharCarrinho(); }
    if (t.id === "pAssinar") { pedirAssinatura(pdv.cliente.nome, total()).then((a) => { if (a) pdv.assinatura = a; desenharCarrinho(); }); return; }
    if (t.id === "pLimpar") { pdv.itens = []; pdv.cliente = {}; pdv.assinatura = null; desenharCarrinho(); return desenharProdutos(); }
    if (t.id === "pCancelaEdicao") { pdv.editando = null; pdv.itens = []; pdv.cliente = {}; pdv.assinatura = null; pdv.origem = "balcao"; pdv.tipo = "retirada"; pdv.pag = "cartao_entrega"; desenharCarrinho(); desenharProdutos(); location.hash = "pedidos"; return; }
    if (t.id === "pBuscaLimpa") { pdv.busca = ""; $("#pBusca").value = ""; $("#pBusca").focus(); return desenharProdutos(); }
    if (t.id === "pBarra") return document.body.classList.add("pdv-carrinho-aberto");
    if (t.id === "pFecharMovel") return document.body.classList.remove("pdv-carrinho-aberto");
  });
  // escolher bairro/rua na lista sem tirar o foco do campo (senão a tela redesenha antes do clique)
  raiz.addEventListener("mousedown", (e) => { if (e.target.closest("[data-bairro],[data-rua]")) e.preventDefault(); });
  raiz.addEventListener("input", (e) => {
    const t = e.target;
    if (t.id === "pBusca") { pdv.busca = t.value; return desenharProdutos(); }
    if (t.id === "pBairroBusca") { if (pdv.cliente.bairro_id) { pdv.cliente.bairro_id = null; } return desenharBairros(); }
    if (t.dataset.f) {
      const antes = t.dataset.f === "tel" ? (especialDe(pdv.cliente.tel)?.telefone || "") + "|" + fiadoDe(pdv.cliente.tel) : null;
      pdv.cliente[t.dataset.f] = t.value;
      if (t.dataset.f === "tel") { pdv.assinatura = null; sugerirCliente(); }
      if (t.dataset.f === "nome") sugerirCliente();
      if (t.dataset.f === "end") sugerirRua(t.value);
      if (t.dataset.f === "taxaManual") { // atualiza o total enquanto digita, sem redesenhar
        $("#pTotalV").textContent = brl(total()); const b = $("#pFinalizar"); if (b && !b.disabled) b.textContent = "Lançar pedido · " + brl(total());
        $("#pBarra").innerHTML = `<span>🧾 Ver pedido</span><span>${brl(total())}</span>`;
      }
      if (antes != null && antes !== (especialDe(pdv.cliente.tel)?.telefone || "") + "|" + fiadoDe(pdv.cliente.tel)) {
        const pos = t.selectionStart; desenharCarrinho(); const n = $("#pTel"); if (n) { n.focus(); n.setSelectionRange(pos, pos); }
      }
    }
  });
  raiz.addEventListener("change", (e) => {
    if (e.target.dataset.redesenha !== undefined) desenharCarrinho();
    if (e.target.id === "pImp") { try { localStorage.setItem("pdvImprimir", e.target.checked ? "1" : "0"); } catch {} }
    if (e.target.id === "pBairroBusca" && pdv.tipo === "entrega") desenharCarrinho();
  });
  raiz.addEventListener("keydown", (e) => {
    if (e.target.id === "pBusca" && e.key === "Enter") { const p = raiz.querySelector("#pProds [data-p]:not([disabled])"); if (p) { adicionar(p.dataset.p); pdv.busca = ""; e.target.value = ""; desenharProdutos(); } }
    if (e.target.id === "pBairroBusca" && e.key === "Enter") { e.preventDefault(); raiz.querySelector("[data-bairro]")?.click(); }
    if (e.target.id === "pTaxa" && e.key === "Enter") { e.preventDefault(); e.target.blur(); }
    if (e.target.id === "pEnd" && e.key === "Enter") { const b = raiz.querySelector("[data-rua]"); if (b) { e.preventDefault(); b.click(); } }
  });
  atalhosPdv = (e) => {
    if (aba !== "pdv" || document.querySelector(".fundo-modal")) return;
    if (e.key === "/" && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName)) { e.preventDefault(); $("#pBusca").focus(); }
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); lancar(); }
    if (e.key === "F2") { e.preventDefault(); lancar(); }
  };
  desenharProdutos(); desenharCarrinho();
  if (matchMedia("(min-width: 900px)").matches) $("#pBusca").focus();
}
let atalhosPdv = null;
document.addEventListener("keydown", (e) => atalhosPdv?.(e));

// carrega fotos só quando aparecem na tela (mais rápido)
const obsImg = "IntersectionObserver" in window ? new IntersectionObserver((ents) => {
  for (const en of ents) if (en.isIntersecting) { const el = en.target; el.style.backgroundImage = `url('${el.dataset.bg.replace(/'/g, "%27")}')`; obsImg.unobserve(el); }
}, { rootMargin: "200px" }) : null;
function carregarImagens(raiz) {
  raiz.querySelectorAll("[data-bg]").forEach((el) => obsImg ? obsImg.observe(el) : (el.style.backgroundImage = `url('${el.dataset.bg}')`));
}

function avisoAcao(msg, botao, acaoFn) {
  let caixa = $("#avisos");
  if (!caixa) { caixa = document.createElement("div"); caixa.id = "avisos"; document.body.appendChild(caixa); }
  const t = document.createElement("div");
  t.className = "toast ok";
  t.innerHTML = `<span>✓</span><div>${esc(msg)}</div>${botao ? `<button class="toast-acao">${esc(botao)}</button>` : ""}`;
  if (botao) t.querySelector("button").onclick = () => { acaoFn(); t.remove(); };
  caixa.appendChild(t);
  setTimeout(() => { t.classList.add("saindo"); setTimeout(() => t.remove(), 300); }, botao ? 8000 : 3000);
}

function escolherAdicionais(p, gs, opcoes, pronto) {
  const escolha = {};
  const m = abrirModal(`<h2>${esc(p.nome)}</h2>
    ${gs.map((g) => `<div style="margin-top:.8rem"><b>${esc(g.nome)}</b> <span class="muted">${g.minimo ? `(escolha ${g.minimo === g.maximo ? g.minimo : g.minimo + " a " + g.maximo})` : `(até ${g.maximo})`}</span>
      ${opcoes.filter((o) => o.grupo_id === g.id && !o.esgotado).map((o) => `<div class="opcao-m"><span>${esc(o.nome)} ${num(o.preco) ? `<span class="muted">+ ${brl(o.preco)}</span>` : ""}</span>
        <span class="qtd" data-o="${o.id}" data-g="${g.id}"><button data-d="-1">−</button><b>0</b><button data-d="1">+</button></span></div>`).join("")}</div>`).join("")}
    <label class="rot">Observação</label><input class="campo" id="aObs">
    <div class="erro" id="aErro"></div><button class="btn bloco" id="aOk">Adicionar</button>`, 520);
  const soma = (gid) => opcoes.filter((o) => o.grupo_id === gid).reduce((s, o) => s + (escolha[o.id] || 0), 0);
  m.querySelectorAll(".qtd button").forEach((b) => b.onclick = () => {
    const box = b.parentElement, g = gs.find((x) => x.id === box.dataset.g), d = Number(b.dataset.d);
    if (d > 0 && soma(g.id) >= g.maximo) { if (g.maximo === 1) opcoes.filter((o) => o.grupo_id === g.id).forEach((o) => delete escolha[o.id]); else return; }
    escolha[box.dataset.o] = Math.max(0, (escolha[box.dataset.o] || 0) + d);
    m.querySelectorAll(".qtd").forEach((q) => q.querySelector("b").textContent = escolha[q.dataset.o] || 0);
  });
  $("#aOk", m).onclick = () => {
    for (const g of gs) if (soma(g.id) < g.minimo) return $("#aErro", m).textContent = `Escolha ${g.minimo} em "${g.nome}".`;
    pronto({ produto_id: p.id, quantidade: 1, observacao: $("#aObs", m).value, adicionais: Object.entries(escolha).filter(([, q]) => q).map(([opcao_id, quantidade]) => ({ opcao_id, quantidade })) });
    m.remove();
  };
}

// ======================================================================
// Financeiro
// ======================================================================
const periodo = { tipo: "7d", de: "", ate: "" };

// ======================================================================
// Mais vendidos e horário de pico
// ======================================================================
async function telaMaisVendidos() {
  const [ini, fim, rotulo] = intervalo();
  C().innerHTML = `<div class="topo-pag">${botaoMenu()}<h1>Mais vendidos e horário de pico</h1>
    <div class="filtros">${[["hoje", "Hoje"], ["ontem", "Ontem"], ["7d", "7 dias"], ["30d", "30 dias"], ["mes", "Este mês"], ["mespassado", "Mês passado"]]
      .map(([k, t]) => `<button data-per="${k}" class="${periodo.tipo === k ? "ativo" : ""}">${t}</button>`).join("")}</div></div>
    <div id="mvCorpo"><p class="muted">Carregando…</p></div>`;
  C().querySelectorAll("[data-per]").forEach((b) => b.onclick = () => { periodo.tipo = b.dataset.per; telaMaisVendidos(); });
  const dur = fim - ini, iniAnt = new Date(ini - dur);
  const h0 = hoje0(), ini28 = new Date(h0); ini28.setDate(ini28.getDate() - 28);
  const desde = new Date(Math.min(iniAnt, ini28));
  let todos;
  try {
    todos = await buscarTodos(() => sb.from("pedidos").select("criado_em,status,itens,total").gte("criado_em", desde.toISOString()).lt("criado_em", fim.toISOString()).order("criado_em"));
  } catch (e) { $("#mvCorpo").innerHTML = `<p class="erro">Erro ao carregar: ${esc(e.message)}</p>`; return; }
  const ok = todos.filter((p) => !["cancelado", "aguardando_pagamento"].includes(p.status));
  const em = (a, b) => ok.filter((p) => { const t = new Date(p.criado_em); return t >= a && t < b; });
  const atual = em(ini, fim), anterior = em(iniAnt, ini);
  const somar = (lista) => {
    const prods = new Map(), ads = new Map();
    for (const p of lista) for (const it of p.itens || []) {
      const x = prods.get(it.nome) || { nome: it.nome, q: 0, v: 0 }; x.q += it.quantidade; x.v += num(it.total); prods.set(it.nome, x);
      for (const a of it.adicionais || []) { const y = ads.get(a.nome) || { nome: a.nome, q: 0 }; y.q += (a.quantidade || 1) * it.quantidade; ads.set(a.nome, y); }
    }
    return { prods, ads };
  };
  const A = somar(atual), P = somar(anterior);
  const lista = [...A.prods.values()].sort((a, b) => b.q - a.q);
  const totQ = lista.reduce((s, x) => s + x.q, 0) || 1, maxQ = Math.max(1, ...lista.map((x) => x.q));
  const variacao = (nome, q) => { const ant = P.prods.get(nome)?.q || 0; if (!ant) return `<span class="muted">novo</span>`; const pct = Math.round((q - ant) / ant * 100);
    return pct === 0 ? `<span class="muted">=</span>` : `<span style="color:${pct > 0 ? "var(--ok,#16a34a)" : "var(--perigo,#dc2626)"}">${pct > 0 ? "▲" : "▼"} ${Math.abs(pct)}%</span>`; };
  const adsLista = [...A.ads.values()].sort((a, b) => b.q - a.q).slice(0, 12), maxA = Math.max(1, ...adsLista.map((x) => x.q));

  // mapa de calor: dia da semana × hora
  const grade = DIAS.map(() => new Array(24).fill(0));
  for (const p of atual) { const t = new Date(p.criado_em); grade[t.getDay()][t.getHours()]++; }
  const horasUsadas = [...Array(24).keys()].filter((hh) => grade.some((d) => d[hh]));
  const hIni = horasUsadas.length ? Math.min(...horasUsadas) : 10, hFim = horasUsadas.length ? Math.max(...horasUsadas) : 14;
  const maxG = Math.max(1, ...grade.flat());
  let pico = null; grade.forEach((d, i) => d.forEach((n, hh) => { if (!pico || n > pico.n) pico = { d: i, hh, n }; }));
  const porHora = new Array(24).fill(0); for (const p of atual) porHora[new Date(p.criado_em).getHours()]++;
  const maxH = Math.max(1, ...porHora);

  // quanto preparar amanhã: média das últimas 4 semanas no mesmo dia da semana
  const amanha = new Date(h0); amanha.setDate(amanha.getDate() + 1);
  const diaAm = amanha.getDay();
  const mesmosDias = ok.filter((p) => { const t = new Date(p.criado_em); return t >= ini28 && t < h0 && t.getDay() === diaAm; });
  const nDias = new Set(mesmosDias.map((p) => new Date(p.criado_em).toDateString())).size;
  const porDia = new Map();
  for (const p of mesmosDias) { const dk = new Date(p.criado_em).toDateString(); for (const it of p.itens || []) { const m = porDia.get(it.nome) || new Map(); m.set(dk, (m.get(dk) || 0) + it.quantidade); porDia.set(it.nome, m); } }
  const preparar = [...porDia.entries()].map(([nome, m]) => { const vals = [...m.values()]; const soma = vals.reduce((a, b) => a + b, 0);
    return { nome, media: soma / Math.max(1, nDias), max: Math.max(...vals) }; }).sort((a, b) => b.media - a.media).slice(0, 12);

  $("#mvCorpo").innerHTML = `
    <div class="kpis">
      <div class="kpi"><span>Itens vendidos · ${esc(rotulo)}</span><b>${totQ === 1 && !lista.length ? 0 : totQ}</b><small>${atual.length} pedidos</small></div>
      <div class="kpi"><span>Campeão</span><b style="font-size:1.05rem">${lista[0] ? esc(lista[0].nome) : "—"}</b><small>${lista[0] ? lista[0].q + " vendidos" : ""}</small></div>
      <div class="kpi"><span>Horário de pico</span><b>${pico?.n ? `${DIAS[pico.d].slice(0, 3)} ${pico.hh}h` : "—"}</b><small>${pico?.n ? pico.n + " pedidos nessa hora" : "sem pedidos"}</small></div>
    </div>
    <div class="caixa"><h2>Produtos mais vendidos</h2>
      ${lista.length ? lista.slice(0, 20).map((x) => `<div class="barra-h"><span class="nome" title="${esc(x.nome)}">${esc(x.nome)}</span><span class="trilho"><span class="enche" style="display:block;width:${(x.q / maxQ * 100).toFixed(1)}%"></span></span>
        <span class="val"><b>${x.q}</b> · ${Math.round(x.q / totQ * 100)}% · ${variacao(x.nome, x.q)}</span></div>`).join("") : `<p class="vazio">Nenhuma venda no período.</p>`}
      <p class="muted" style="font-size:.82rem;margin-bottom:0">${lista.length > 20 ? `Os 20 primeiros de ${lista.length} produtos. ` : ""}Quantidade · % dos itens · comparação com o período anterior de mesmo tamanho.</p></div>
    <div class="caixa"><h2>📦 Quanto preparar ${DIAS[diaAm].toLowerCase()} (amanhã)</h2>
      ${preparar.length ? `<table class="t"><tr><th>Produto</th><th>Média por ${DIAS[diaAm].toLowerCase()}</th><th>Maior venda</th></tr>${preparar.map((x) => `<tr><td>${esc(x.nome)}</td><td><b>${x.media.toFixed(1).replace(".", ",")}</b></td><td>${x.max}</td></tr>`).join("")}</table>
        <p class="muted" style="font-size:.82rem;margin-bottom:0">Baseado nas últimas 4 ${DIAS[diaAm].toLowerCase()}s (${nDias} com vendas). Pedidos agendados para amanhã aparecem na tela de Pedidos.</p>`
        : `<p class="vazio">Ainda não há vendas de ${DIAS[diaAm].toLowerCase()} nas últimas 4 semanas.</p>`}</div>
    <div class="caixa"><h2>Pedidos por hora</h2>
      <div class="colunas-hora">${[...Array(hFim - hIni + 1).keys()].map((i) => { const n = porHora[hIni + i]; return `<div style="height:${(n / maxH * 100).toFixed(1)}%" title="${hIni + i}h: ${n} pedidos">${n ? `<span>${n}</span>` : ""}</div>`; }).join("")}</div>
      <div class="rotulos-hora">${[...Array(hFim - hIni + 1).keys()].map((i) => `<span>${hIni + i}h</span>`).join("")}</div></div>
    <div class="caixa"><h2>Dia da semana × hora</h2>
      <div class="rolagem"><table class="t" style="text-align:center"><tr><th></th>${[...Array(hFim - hIni + 1).keys()].map((i) => `<th>${hIni + i}h</th>`).join("")}</tr>
      ${DIAS.map((d, i) => `<tr><td style="text-align:left"><b>${d.slice(0, 3)}</b></td>${[...Array(hFim - hIni + 1).keys()].map((k) => { const n = grade[i][hIni + k];
        return `<td style="background:${n ? `rgba(220,38,38,${(0.12 + 0.78 * n / maxG).toFixed(2)})` : "transparent"};color:${n / maxG > .55 ? "#fff" : "inherit"};font-weight:${n ? 700 : 400}">${n || ""}</td>`; }).join("")}</tr>`).join("")}</table></div>
      <p class="muted" style="font-size:.82rem;margin-bottom:0">Número de pedidos em cada dia e hora do período. Quanto mais forte a cor, mais movimento.</p></div>
    <div class="caixa"><h2>Adicionais mais pedidos</h2>
      ${adsLista.length ? adsLista.map((x) => `<div class="barra-h"><span class="nome">${esc(x.nome)}</span><span class="trilho"><span class="enche" style="display:block;width:${(x.q / maxA * 100).toFixed(1)}%"></span></span><span class="val"><b>${x.q}</b></span></div>`).join("") : `<p class="vazio">Nenhum adicional no período.</p>`}</div>`;
}
function intervalo() {
  const h = hoje0(), d = (n) => { const x = new Date(h); x.setDate(x.getDate() + n); return x; };
  switch (periodo.tipo) {
    case "hoje": return [h, d(1), "Hoje"];
    case "ontem": return [d(-1), h, "Ontem"];
    case "7d": return [d(-6), d(1), "Últimos 7 dias"];
    case "30d": return [d(-29), d(1), "Últimos 30 dias"];
    case "mes": return [new Date(h.getFullYear(), h.getMonth(), 1), d(1), "Este mês"];
    case "mespassado": return [new Date(h.getFullYear(), h.getMonth() - 1, 1), new Date(h.getFullYear(), h.getMonth(), 1), "Mês passado"];
    default: {
      const a = periodo.de ? new Date(periodo.de + "T00:00") : d(-6), b = periodo.ate ? new Date(periodo.ate + "T00:00") : h;
      b.setDate(b.getDate() + 1); return [a, b, "Período"];
    }
  }
}

function barrasH(lista, fmt = brl) {
  const max = Math.max(1, ...lista.map((x) => x.v));
  return lista.map((x) => `<div class="barra-h"><span title="${esc(x.k)}" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(x.k)}</span>
    <div class="trilho"><i style="width:${(x.v / max * 100).toFixed(1)}%"></i></div><span class="num">${fmt(x.v)}${x.extra ? `<br><small class="muted">${x.extra}</small>` : ""}</span></div>`).join("") || `<p class="vazio">Sem dados</p>`;
}

async function telaFinanceiro() {
  const [ini, fim, rotulo] = intervalo();
  C().innerHTML = `<div class="topo-pag">${botaoMenu()}<h1>Financeiro</h1>
    <div class="filtros">${[["hoje", "Hoje"], ["ontem", "Ontem"], ["7d", "7 dias"], ["30d", "30 dias"], ["mes", "Este mês"], ["mespassado", "Mês passado"], ["custom", "Escolher datas"]]
      .map(([k, t]) => `<button data-per="${k}" class="${periodo.tipo === k ? "ativo" : ""}">${t}</button>`).join("")}
      ${periodo.tipo === "custom" ? `<input type="date" class="campo" id="fDe" style="width:auto" value="${periodo.de}"> até <input type="date" class="campo" id="fAte" style="width:auto" value="${periodo.ate}">` : ""}
    </div></div><div id="fCorpo"><p class="muted">Carregando…</p></div>`;
  C().querySelectorAll("[data-per]").forEach((b) => b.onclick = () => { periodo.tipo = b.dataset.per; telaFinanceiro(); });
  $("#fDe")?.addEventListener("change", (e) => { periodo.de = e.target.value; telaFinanceiro(); });
  $("#fAte")?.addEventListener("change", (e) => { periodo.ate = e.target.value; telaFinanceiro(); });

  let todos;
  try {
    todos = await buscarTodos(() => sb.from("pedidos").select("id,numero,criado_em,status,canal,tipo,bairro,itens,subtotal,taxa_entrega,desconto,total,pagamento,pagamento_status,cliente_nome,cliente_telefone,entregador_id,cupom_codigo")
      .gte("criado_em", ini.toISOString()).lt("criado_em", fim.toISOString()).order("criado_em"));
  } catch (e) { $("#fCorpo").innerHTML = `<p class="erro">Erro ao carregar: ${esc(e.message)}</p>`; return; }

  const validos = todos.filter((p) => !["cancelado", "aguardando_pagamento"].includes(p.status));
  const cancelados = todos.filter((p) => p.status === "cancelado");
  const soma = (arr, f) => arr.reduce((s, p) => s + num(p[f]), 0);
  const fat = soma(validos, "total");
  const pixAberto = validos.filter((p) => p.pagamento === "pix_entrega" && p.pagamento_status !== "pago");

  // vendas por dia (ou por hora se for um dia só)
  const umDia = (fim - ini) <= 86400000;
  const baldes = new Map();
  if (umDia) for (let h = 0; h < 24; h++) baldes.set(h, 0);
  else for (let d = new Date(ini); d < fim; d.setDate(d.getDate() + 1)) baldes.set(d.toISOString().slice(0, 10), 0);
  const chaveDia = (iso) => { const d = new Date(iso); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).toISOString().slice(0, 10); };
  for (const p of validos) { const k = umDia ? new Date(p.criado_em).getHours() : chaveDia(p.criado_em); if (baldes.has(k)) baldes.set(k, baldes.get(k) + num(p.total)); }
  const maxB = Math.max(1, ...baldes.values());
  const rotB = (k) => umDia ? `${k}h` : `${k.slice(8, 10)}/${k.slice(5, 7)}`;
  const mostrarCada = baldes.size > 16 ? Math.ceil(baldes.size / 12) : 1;

  const agrupar = (arr, chave, valor = (p) => num(p.total)) => {
    const m = new Map();
    for (const p of arr) { const k = chave(p); if (k == null) continue; const x = m.get(k) || { k, v: 0, n: 0 }; x.v += valor(p); x.n++; m.set(k, x); }
    return [...m.values()].sort((a, b) => b.v - a.v);
  };
  const porPag = agrupar(validos, (p) => NOMES_PAGAMENTO[p.pagamento]).map((x) => ({ ...x, extra: `${x.n} pedidos` }));
  const porCanal = agrupar(validos, (p) => CANAIS[p.canal]?.nome || p.canal).map((x) => ({ ...x, extra: `${x.n} pedidos` }));
  const porTipo = agrupar(validos, (p) => p.tipo === "entrega" ? "Entrega" : "Retirada").map((x) => ({ ...x, extra: `${x.n} pedidos` }));
  const porBairro = agrupar(validos.filter((p) => p.tipo === "entrega"), (p) => p.bairro || "Sem bairro").map((x) => ({ ...x, extra: `${x.n} pedidos` })).slice(0, 10);
  const prods = new Map();
  for (const p of validos) for (const it of p.itens || []) { const x = prods.get(it.nome) || { k: it.nome, v: 0, q: 0 }; x.v += num(it.total); x.q += it.quantidade; prods.set(it.nome, x); }
  const topProd = [...prods.values()].sort((a, b) => b.q - a.q).slice(0, 10);
  const porHora = new Array(24).fill(0); for (const p of validos) porHora[new Date(p.criado_em).getHours()]++;
  const maxH = Math.max(1, ...porHora);
  const cupons = agrupar(validos.filter((p) => p.cupom_codigo), (p) => p.cupom_codigo, (p) => num(p.desconto)).map((x) => ({ ...x, extra: `${x.n} usos` }));

  $("#fCorpo").innerHTML = `
    <div class="kpis">
      <div class="kpi"><span>Faturamento · ${esc(rotulo)}</span><b>${brl(fat)}</b><small>${validos.length} pedidos</small></div>
      <div class="kpi"><span>Ticket médio</span><b>${brl(validos.length ? fat / validos.length : 0)}</b><small>por pedido</small></div>
      <div class="kpi"><span>Produtos vendidos</span><b>${brl(soma(validos, "subtotal"))}</b><small>sem taxa de entrega</small></div>
      <div class="kpi"><span>Taxas de entrega</span><b>${brl(soma(validos, "taxa_entrega"))}</b><small>${validos.filter((p) => p.tipo === "entrega").length} entregas</small></div>
      <div class="kpi"><span>Descontos (cupons)</span><b>${brl(soma(validos, "desconto"))}</b><small>${validos.filter((p) => num(p.desconto)).length} pedidos</small></div>
      <div class="kpi"><span>Pix a confirmar</span><b style="color:${pixAberto.length ? "var(--alerta)" : "inherit"}">${brl(soma(pixAberto, "total"))}</b><small>${pixAberto.length} pedidos</small></div>
      <div class="kpi"><span>Cancelados</span><b style="color:${cancelados.length ? "var(--perigo)" : "inherit"}">${cancelados.length}</b><small>${brl(soma(cancelados, "total"))}</small></div>
    </div>
    <div class="caixa"><h2>${umDia ? "Vendas por hora" : "Vendas por dia"} <button class="btn sec peq" id="exportar">⬇ Exportar planilha (CSV)</button></h2>
      <div class="graf-barras">${[...baldes.entries()].map(([k, v], i) => `<div class="b"><span class="tip">${rotB(k)}: ${brl(v)}</span><i style="height:${(v / maxB * 100).toFixed(1)}%"></i><small>${i % mostrarCada ? "&nbsp;" : rotB(k)}</small></div>`).join("")}</div>
    </div>
    <div class="grade2" style="gap:1rem">
      <div class="caixa"><h2>Formas de pagamento</h2>${barrasH(porPag)}</div>
      <div class="caixa"><h2>Canal e tipo</h2>${barrasH(porCanal)}${barrasH(porTipo)}</div>
      <div class="caixa"><h2>Produtos mais vendidos</h2>${barrasH(topProd.map((x) => ({ k: x.k, v: x.q, extra: brl(x.v) })), (v) => v + " un.")}</div>
      <div class="caixa"><h2>Bairros</h2>${barrasH(porBairro)}</div>
      <div class="caixa"><h2>Horários de pico</h2><div class="graf-barras" style="height:150px">${porHora.map((v, h) => `<div class="b"><span class="tip">${h}h: ${v} pedidos</span><i style="height:${(v / maxH * 100).toFixed(1)}%"></i><small>${h % 3 ? "&nbsp;" : h + "h"}</small></div>`).join("")}</div></div>
      <div class="caixa"><h2>Cupons usados</h2>${barrasH(cupons)}</div>
    </div>`;
  $("#exportar").onclick = () => {
    const cab = ["numero", "data", "hora", "status", "canal", "tipo", "bairro", "cliente", "telefone", "subtotal", "taxa_entrega", "desconto", "total", "pagamento", "situacao_pagamento", "cupom", "itens"];
    const linhas = todos.map((p) => [p.numero, dataBR(p.criado_em), hora(p.criado_em), NOMES_STATUS[p.status], p.canal, p.tipo, p.bairro || "", p.cliente_nome, p.cliente_telefone || "",
      num(p.subtotal).toFixed(2).replace(".", ","), num(p.taxa_entrega).toFixed(2).replace(".", ","), num(p.desconto).toFixed(2).replace(".", ","), num(p.total).toFixed(2).replace(".", ","),
      NOMES_PAGAMENTO[p.pagamento], NOMES_PAG_STATUS[p.pagamento_status], p.cupom_codigo || "", (p.itens || []).map((i) => `${i.quantidade}x ${i.nome}`).join(" | ")]);
    const csv = "﻿" + [cab, ...linhas].map((l) => l.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(";")).join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    a.download = `pedidos-${ini.toISOString().slice(0, 10)}.csv`; a.click();
  };
}

// ======================================================================
// Clientes
// ======================================================================
let buscaCli = "";
async function telaClientes() {
  C().innerHTML = `<div class="topo-pag">${botaoMenu()}<h1>Clientes</h1><input class="campo" id="cBusca" style="max-width:320px" placeholder="🔎 Nome ou telefone" value="${esc(buscaCli)}">
    <label class="btn sec" style="cursor:pointer">📥 Importar planilha<input type="file" id="cImport" accept=".xlsx,.xls,.csv" hidden></label></div><div id="cImpMsg"></div><div id="cCorpo"><p class="muted">Carregando…</p></div>`;
  $("#cImport").onchange = async (e) => {
    const f = e.target.files?.[0]; if (!f) return;
    const msg = $("#cImpMsg"); msg.innerHTML = `<p class="muted">Lendo ${esc(f.name)}…</p>`;
    try {
      const r = await importarClientes(f, (t) => { msg.innerHTML = `<p class="muted">${esc(t)}</p>`; });
      const ok = `<div class="caixa" style="border-left:4px solid #16a34a"><b>✓ ${r.salvos} clientes importados</b> <span class="muted">(${r.comTel} com telefone, ${r.salvos - r.comTel} só com nome${r.ignorados ? `, ${r.ignorados} linhas sem nome ignoradas` : ""})</span></div>`;
      indiceClientes = null; await telaClientes(); const m2 = $("#cImpMsg"); if (m2) m2.innerHTML = ok;
    } catch (err) { msg.innerHTML = `<p class="erro">Não consegui importar: ${esc(err.message || String(err))}</p>`; }
    e.target.value = "";
  };
  let todos;
  try {
    todos = await buscarTodos(() => sb.from("pedidos").select("cliente_nome,cliente_telefone,total,criado_em,status,bairro,endereco").neq("status", "cancelado").not("cliente_telefone", "is", null).order("criado_em"));
  } catch (e) { $("#cCorpo").innerHTML = `<p class="erro">${esc(e.message)}</p>`; return; }
  const m = new Map();
  for (const p of todos) {
    if (p.status === "aguardando_pagamento") continue;
    const c = m.get(p.cliente_telefone) || { tel: p.cliente_telefone, n: 0, v: 0, primeiro: p.criado_em };
    c.nome = p.cliente_nome; c.n++; c.v += num(p.total); c.ultimo = p.criado_em; c.bairro = p.bairro || c.bairro; c.end = p.endereco || c.end;
    m.set(p.cliente_telefone, c);
  }
  let importados = 0;
  try {
    const cads = await buscarTodos(() => sb.from("clientes").select("telefone,nome,bairro,pedidos_antes,gasto_antes,ultima_compra_antes,criado_em").order("id"));
    importados = cads.length;
    for (const k of cads) {
      const ant = k.ultima_compra_antes || k.criado_em;
      const c = k.telefone && m.get(k.telefone);
      if (c) { c.n += k.pedidos_antes; c.v += num(k.gasto_antes); if (ant < c.primeiro) c.primeiro = ant; c.bairro = c.bairro || k.bairro; continue; }
      m.set(k.telefone || "n:" + k.nome, { tel: k.telefone || "", nome: k.nome, n: k.pedidos_antes, v: num(k.gasto_antes), primeiro: ant, ultimo: ant, bairro: k.bairro, end: null });
    }
  } catch { /* tabela ainda não existe */ }
  const clientes = [...m.values()].sort((a, b) => b.v - a.v);
  const lerLS = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const camp = lerLS("campanha", { ativa: false, dias: 30, msg: "Oi, {nome}! Sentimos sua falta aqui na {loja} 😊\nPra você voltar, use o cupom *VOLTA10* e ganhe 10% de desconto no próximo pedido:\n{link}" });
  const enviados = lerLS("campanhaEnviados", {});
  const salvarCamp = () => { try { localStorage.setItem("campanha", JSON.stringify(camp)); localStorage.setItem("campanhaEnviados", JSON.stringify(enviados)); } catch {} };
  const linkCard = enderecoSite();
  const textoCamp = (c) => camp.msg.replaceAll("{nome}", c.nome.split(" ")[0]).replaceAll("{loja}", loja.nome).replaceAll("{link}", linkCard);
  const desenhar = () => {
    const t = buscaCli.trim().toLowerCase(), td = t.replace(/\D/g, "");
    const dias = (iso) => Math.floor((Date.now() - new Date(iso)) / 86400000);
    const lista = clientes.filter((c) => (!t || c.nome.toLowerCase().includes(t) || (td && c.tel.includes(td))) && (!camp.ativa || dias(c.ultimo) >= camp.dias))
      .sort((a, b) => camp.ativa ? (enviados[a.tel] ? 1 : 0) - (enviados[b.tel] ? 1 : 0) || b.v - a.v : 0);
    $("#cCorpo").innerHTML = `<div class="kpis">
        <div class="kpi"><span>Clientes</span><b>${clientes.length}</b></div>
        <div class="kpi"><span>Voltaram a comprar</span><b>${clientes.filter((c) => c.n > 1).length}</b><small>${clientes.length ? Math.round(clientes.filter((c) => c.n > 1).length / clientes.length * 100) : 0}% dos clientes</small></div>
        <div class="kpi"><span>Novos nos últimos 30 dias</span><b>${clientes.filter((c) => dias(c.primeiro) <= 30).length}</b></div>
        <div class="kpi"><span>Sumidos há +30 dias</span><b>${clientes.filter((c) => dias(c.ultimo) > 30).length}</b><small>bom para mandar cupom</small></div>
      </div>
      <div class="caixa"><h2>📣 Campanha para cliente sumido <label class="check" style="margin:0;font-size:.95rem;font-weight:500"><input type="checkbox" id="campAtiva" ${camp.ativa ? "checked" : ""}> mostrar só os sumidos</label></h2>
        ${camp.ativa ? `<div class="grade2"><div><label class="rot">Sem pedir há pelo menos</label><div style="display:flex;gap:.4rem;align-items:center"><input class="campo curto" id="campDias" inputmode="numeric" value="${camp.dias}"> dias
            <span class="muted">· ${lista.length} cliente(s) · ${lista.filter((c) => enviados[c.tel]).length} já chamados</span></div>
            <p class="muted" style="font-size:.85rem">Crie o cupom (ex.: VOLTA10) na aba Cupons antes de enviar. Toque em 📣 em cada cliente: abre o WhatsApp com a mensagem pronta, é só enviar.</p></div>
          <div><label class="rot">Mensagem <span class="muted">({nome}, {loja} e {link} são trocados sozinhos)</span></label><textarea class="campo" id="campMsg" rows="4">${esc(camp.msg)}</textarea></div></div>`
          : `<p class="muted" style="margin:0">Liste quem não pede há um tempo e mande uma mensagem com cupom pelo WhatsApp, um por um.</p>`}</div>
      <div class="caixa"><table class="t"><tr><th>Cliente</th><th>WhatsApp</th><th>Bairro</th><th class="num">Pedidos</th><th class="num">Total gasto</th><th class="num">Ticket</th><th>Último pedido</th><th></th></tr>
      ${lista.slice(0, 300).map((c) => `<tr><td><b>${esc(c.nome)}</b></td><td>${c.tel ? esc(foneBonito(c.tel)) : '<span class="muted">—</span>'}</td><td>${esc(c.bairro || "—")}</td><td class="num">${c.n}</td><td class="num">${brl(c.v)}</td><td class="num">${c.n ? brl(c.v / c.n) : "—"}</td>
        <td>${dataBR(c.ultimo)} <span class="muted">(${dias(c.ultimo) === 0 ? "hoje" : dias(c.ultimo) + " dias"})</span></td>
        <td style="white-space:nowrap">${!c.tel ? "" : camp.ativa ? `<a class="btn ${enviados[c.tel] ? "sec" : ""} peq" data-camp="${esc(c.tel)}" target="_blank" href="https://wa.me/${foneWhats(c.tel)}?text=${encodeURIComponent(textoCamp(c))}">📣 ${enviados[c.tel] ? "enviado " + dataBR(enviados[c.tel]).slice(0, 5) : "Enviar"}</a>`
          : `<a class="btn sec peq" target="_blank" href="https://wa.me/${foneWhats(c.tel)}?text=${encodeURIComponent(`Olá, ${c.nome.split(" ")[0]}! Aqui é da ${loja.nome} 😊`)}">💬</a>`}</td></tr>`).join("") || `<tr><td colspan="8" class="vazio">Nenhum cliente encontrado</td></tr>`}</table>
      ${lista.length > 300 ? `<p class="muted">Mostrando 300 de ${lista.length}. Use a busca.</p>` : ""}</div>`;
  };
  $("#cBusca").oninput = (e) => { buscaCli = e.target.value; desenhar(); };
  $("#cCorpo").addEventListener("change", (e) => {
    if (e.target.id === "campAtiva") { camp.ativa = e.target.checked; salvarCamp(); desenhar(); }
    if (e.target.id === "campDias") { const d = parseInt(e.target.value); camp.dias = Number.isFinite(d) && d >= 0 ? d : 30; salvarCamp(); desenhar(); }
    if (e.target.id === "campMsg") { camp.msg = e.target.value; salvarCamp(); desenhar(); }
  });
  $("#cCorpo").addEventListener("click", (e) => {
    const a = e.target.closest("[data-camp]"); if (!a) return;
    enviados[a.dataset.camp] = new Date().toISOString(); salvarCamp(); setTimeout(desenhar, 300);
  });
  desenhar();
}

// Importa a planilha de clientes do sistema antigo (Anota AI e parecidos): Nome, Telefone, Endereço, Complemento,
// Qtd. Pedidos, Valor Total, Última Compra, Observação Interna. O CPF/CNPJ não é importado.
async function importarClientes(arquivo, progresso) {
  const XLSX = await import("https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs");
  const wb = XLSX.read(await arquivo.arrayBuffer(), { type: "array" });
  const linhas = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: null, raw: true });
  const sem = (t) => String(t ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
  const col = (l, ...nomes) => { for (const k of Object.keys(l)) if (nomes.includes(sem(k))) return l[k]; return null; };
  const fone = (t) => {
    for (const parte of String(t ?? "").split(/[;,/|]/)) {
      let d = parte.replace(/\D/g, "");
      if (/^(0|400|300|800)/.test(d)) continue; // central do iFood/aplicativo (número mascarado), não é o do cliente
      if (d.startsWith("55") && d.length >= 12) d = d.slice(2);
      if (d.length === 8 || d.length === 9) d = "43" + d;
      if (d.length === 10 || d.length === 11) return d;
    }
    return null;
  };
  const dataISO = (v) => {
    if (v == null || v === "") return null;
    if (typeof v === "number") { const d = new Date(Math.round((v - 25569) * 86400000)); return isNaN(d) ? null : d.toISOString().slice(0, 10); }
    const m = String(v).match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/); return m ? `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}` : null;
  };
  const numero = (v) => typeof v === "number" ? v : Number(String(v ?? "0").replace(/\./g, "").replace(",", ".")) || 0;
  // número que aparece em vários clientes diferentes também é central de aplicativo: descarta
  const freq = new Map(); linhas.forEach((l) => { const t = fone(col(l, "telefone", "celular", "whatsapp", "fone")); if (t) freq.set(t, (freq.get(t) || 0) + 1); });
  const porChave = new Map(); let ignorados = 0;
  for (const l of linhas) {
    const nome = String(col(l, "nome", "cliente", "nome do cliente") ?? "").trim().replace(/\s+/g, " ");
    if (!nome) { ignorados++; continue; }
    let tel = fone(col(l, "telefone", "celular", "whatsapp", "fone"));
    if (tel && freq.get(tel) > 3) tel = null;
    const ends = String(col(l, "endereco", "enderecos") ?? "").split(";").map((t) => t.trim()).filter(Boolean).map((t) => {
      const m = t.match(/^([^,]+),\s*(.+?)\s+-\s+(.+)$/);
      return m ? { cidade: m[1].trim(), bairro: m[2].trim(), endereco: m[3].trim(), texto: t } : { cidade: null, bairro: null, endereco: t, texto: t };
    });
    // endereço principal: o que mais se repete (de preferência em Apucarana); empate fica o último da lista
    const conta = new Map(); ends.forEach((e, i) => conta.set(e.texto, { e, n: (conta.get(e.texto)?.n || 0) + 1, i }));
    const princ = [...conta.values()].sort((a, b) => ((sem(b.e.cidade) === "apucarana") - (sem(a.e.cidade) === "apucarana")) || b.n - a.n || b.i - a.i)[0]?.e;
    const chave = tel || "nome:" + sem(nome);
    const ja = porChave.get(chave);
    if (ja) { // mesmo cliente repetido na planilha: soma o histórico
      ja.pedidos_antes += Math.round(numero(col(l, "qtd. pedidos", "qtd pedidos", "pedidos")));
      ja.gasto_antes = Math.round((ja.gasto_antes + numero(col(l, "valor total", "total"))) * 100) / 100;
      const u = dataISO(col(l, "ultima compra", "última compra")); if (u && (!ja.ultima_compra_antes || u > ja.ultima_compra_antes)) ja.ultima_compra_antes = u;
      if (!ja.endereco && princ) Object.assign(ja, { endereco: princ.endereco, bairro: princ.bairro, cidade: princ.cidade });
      continue;
    }
    porChave.set(chave, { chave, telefone: tel, nome, endereco: princ?.endereco || null, bairro: princ?.bairro || null, cidade: princ?.cidade || null,
      enderecos: ends.map(({ texto, ...r }) => r), pedidos_antes: Math.round(numero(col(l, "qtd. pedidos", "qtd pedidos", "pedidos"))),
      gasto_antes: Math.round(numero(col(l, "valor total", "total")) * 100) / 100, ultima_compra_antes: dataISO(col(l, "ultima compra", "última compra")),
      obs: col(l, "observacao interna", "observacao") || null, origem: "importado" });
  }
  const todos = [...porChave.values()];
  if (!todos.length) throw new Error("A planilha não tem a coluna \"Nome\" ou está vazia.");
  for (let i = 0; i < todos.length; i += 400) {
    progresso?.(`Salvando ${Math.min(i + 400, todos.length)} de ${todos.length}…`);
    const { error } = await sb.from("clientes").upsert(todos.slice(i, i + 400), { onConflict: "chave" });
    if (error) throw error;
  }
  return { salvos: todos.length, comTel: todos.filter((c) => c.telefone).length, ignorados };
}

// ======================================================================
// Clientes especiais e fiado (só a loja vê)
// ======================================================================
let especiais = new Map(), fiadoAberto = new Map(), especiaisCarregados = 0;
const soDigitos = (t) => String(t || "").replace(/\D/g, "");
const especialDe = (tel) => { const d = soDigitos(tel); return d.length >= 10 ? especiais.get(d) || null : null; };
const fiadoDe = (tel) => { const d = soDigitos(tel); return d.length >= 10 ? fiadoAberto.get(d)?.total || 0 : 0; };
async function carregarEspeciais(forcar = false) {
  if (!forcar && Date.now() - especiaisCarregados < 60000) return;
  const [e, f] = await Promise.all([
    sb.from("clientes_especiais").select("*").order("nome"),
    sb.from("pedidos").select("id,numero,criado_em,cliente_nome,cliente_telefone,total,itens,assinatura,status").eq("pagamento", "fiado").is("fiado_pago_em", null).neq("status", "cancelado").order("criado_em").limit(2000),
  ]);
  if (e.error) registrarErro("clientes especiais", new Error(e.error.message)); else especiais = new Map((e.data || []).map((c) => [c.telefone, c]));
  if (f.error) return registrarErro("fiado", new Error(f.error.message));
  fiadoAberto = new Map();
  for (const p of f.data || []) {
    const k = soDigitos(p.cliente_telefone), x = fiadoAberto.get(k) || { tel: k, nome: p.cliente_nome, total: 0, peds: [] };
    x.total += num(p.total); x.peds.push(p); x.nome = p.cliente_nome; fiadoAberto.set(k, x);
  }
  especiaisCarregados = Date.now();
}

/** Abre a tela de assinatura. Resolve com a imagem (data URL PNG) ou null. */
function pedirAssinatura(nome, valor) {
  return new Promise((resolver) => {
    const f = abrirModal(`<h2 style="margin:0 0 .2rem">✍ Assinatura do fiado</h2>
      <p class="muted" style="margin:0 0 .6rem">${esc(nome || "Cliente")} · <b>${brl(valor)}</b> — assine com o dedo ou o mouse.</p>
      <canvas id="tela-ass" class="tela-ass"></canvas>
      <div style="display:flex;gap:.6rem;justify-content:space-between;margin-top:.8rem"><button class="btn sec" data-limpar>Limpar</button>
        <span><button class="btn sec" data-nao>Cancelar</button> <button class="btn ok" data-sim>Confirmar assinatura</button></span></div>`, 620);
    const cv = f.querySelector("canvas"), ctx = cv.getContext("2d");
    const ajustar = () => { const r = cv.getBoundingClientRect(), k = window.devicePixelRatio || 1; cv.width = Math.round(r.width * k); cv.height = Math.round(r.height * k);
      ctx.setTransform(k, 0, 0, k, 0, 0); ctx.lineWidth = 2.6; ctx.lineCap = ctx.lineJoin = "round"; ctx.strokeStyle = "#000"; };
    requestAnimationFrame(ajustar);
    let desenhando = false, riscos = 0, ult = null;
    const pt = (e) => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    cv.addEventListener("pointerdown", (e) => { desenhando = true; ult = pt(e); cv.setPointerCapture(e.pointerId); ctx.beginPath(); ctx.arc(ult[0], ult[1], 1.2, 0, 7); ctx.fill(); e.preventDefault(); });
    cv.addEventListener("pointermove", (e) => { if (!desenhando) return; const p = pt(e); ctx.beginPath(); ctx.moveTo(...ult); ctx.lineTo(...p); ctx.stroke(); ult = p; riscos++; e.preventDefault(); });
    const parar = () => { desenhando = false; };
    cv.addEventListener("pointerup", parar); cv.addEventListener("pointercancel", parar);
    const fechar = (v) => { f.remove(); resolver(v); };
    f.querySelector(".fechar").addEventListener("click", () => resolver(null));
    f.querySelector("[data-limpar]").onclick = () => { ctx.clearRect(0, 0, cv.width, cv.height); riscos = 0; };
    f.querySelector("[data-nao]").onclick = () => fechar(null);
    f.querySelector("[data-sim]").onclick = () => {
      if (riscos < 8) return aviso("Faça a assinatura no quadro", "erro");
      // reduz para ~500px de largura com fundo branco (fica leve para guardar e imprimir)
      const larg = Math.min(500, cv.width), alt = Math.round(cv.height * larg / cv.width);
      const c2 = document.createElement("canvas"); c2.width = larg; c2.height = alt;
      const x = c2.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, larg, alt); x.drawImage(cv, 0, 0, larg, alt);
      fechar(c2.toDataURL("image/png"));
    };
  });
}

function verAssinatura(p) {
  abrirModal(`<h2 style="margin:0 0 .3rem">Pedido #${p.numero} · ${esc(p.cliente_nome)}</h2>
    <p class="muted" style="margin:0 0 .6rem">${dataBR(p.criado_em)} às ${hora(p.criado_em)} · <b>${brl(p.total)}</b></p>
    <div style="font-size:.9rem;margin-bottom:.6rem">${(p.itens || []).map((i) => `${i.quantidade}x ${esc(i.nome)}`).join("<br>")}</div>
    ${p.assinatura ? `<img src="${esc(p.assinatura)}" alt="Assinatura" style="width:100%;border:1px solid var(--linha);border-radius:8px;background:#fff">` : `<p class="vazio">Sem assinatura</p>`}
    <div style="margin-top:.8rem;text-align:right"><button class="btn sec" data-imp-ped>🖨 Imprimir comprovante</button></div>`, 560)
    .querySelector("[data-imp-ped]").onclick = async () => {
      const { data } = await sb.from("pedidos").select("*").eq("id", p.id).single();
      if (data) imprimir(data);
    };
}

const FORMAS_RECEBER = [["dinheiro", "💵 Dinheiro"], ["pix_entrega", "💠 Pix"], ["cartao_entrega", "💳 Cartão"]];
async function receberFiado(peds, nome) {
  const total = peds.reduce((s, p) => s + num(p.total), 0);
  const forma = await new Promise((ok) => {
    const f = abrirModal(`<h2 style="margin:0 0 .3rem">Receber fiado</h2>
      <p class="muted" style="margin:0 0 .8rem">${esc(nome)} · ${peds.length} pedido${peds.length === 1 ? "" : "s"} · <b>${brl(total)}</b><br>Como o cliente pagou?</p>
      <div class="seg">${FORMAS_RECEBER.map(([v, t]) => `<button data-f="${v}">${t}</button>`).join("")}</div>`, 420);
    f.querySelectorAll("[data-f]").forEach((b) => b.onclick = () => { f.remove(); ok(b.dataset.f); });
    f.querySelector(".fechar").addEventListener("click", () => ok(null));
  });
  if (!forma) return false;
  const { error } = await sb.from("pedidos").update({ fiado_pago_em: new Date().toISOString(), fiado_pago_como: forma, pagamento_status: "pago" }).in("id", peds.map((p) => p.id));
  if (error) { aviso(error.message, "erro"); return false; }
  aviso(`Recebido ${brl(total)} de ${nome}`, "ok");
  return true;
}

async function telaFiado() {
  C().innerHTML = `<div class="topo-pag">${botaoMenu()}<h1>Fiado e clientes especiais</h1><button class="btn" id="novoEsp">+ Cliente especial</button></div><div id="fiCorpo"><p class="muted">Carregando…</p></div>`;
  await carregarEspeciais(true);
  const desde = new Date(hoje0()); desde.setDate(desde.getDate() - 30);
  const { data: recebidos } = await sb.from("pedidos").select("id,numero,cliente_nome,total,fiado_pago_em,fiado_pago_como").eq("pagamento", "fiado").gte("fiado_pago_em", desde.toISOString()).order("fiado_pago_em", { ascending: false }).limit(200);
  const devedores = [...fiadoAberto.values()].sort((a, b) => b.total - a.total);
  const totalAberto = devedores.reduce((s, d) => s + d.total, 0);
  const esp = [...especiais.values()];
  $("#fiCorpo").innerHTML = `<div class="kpis"><div class="kpi"><span>Fiado em aberto</span><b style="color:${totalAberto ? "var(--alerta)" : "inherit"}">${brl(totalAberto)}</b><small>${devedores.length} cliente(s)</small></div>
      <div class="kpi"><span>Recebido nos últimos 30 dias</span><b>${brl((recebidos || []).reduce((s, p) => s + num(p.total), 0))}</b><small>${(recebidos || []).length} pedidos</small></div>
      <div class="kpi"><span>Clientes especiais</span><b>${esp.length}</b><small>taxa de entrega própria</small></div></div>
    <div class="caixa"><h2>📝 Quem está devendo</h2>
      ${devedores.length ? devedores.map((d) => `<div class="devedor" data-tel="${esc(d.tel)}">
        <div class="ent-topo"><div><b>${esc(d.nome)}</b> <span class="muted">${esc(foneBonito(d.tel))}</span><br><span class="muted">${d.peds.length} pedido(s) · desde ${dataBR(d.peds[0].criado_em)}</span>
          ${especiais.get(d.tel)?.limite_fiado != null ? `<span class="muted"> · limite ${brl(especiais.get(d.tel).limite_fiado)}</span>` : ""}</div>
          <div class="acs"><b style="font-size:1.15rem">${brl(d.total)}</b> <button class="btn sec peq" data-ver-dev>Ver</button> <button class="btn sec peq" data-cobrar title="Mandar a conta no WhatsApp">💬 Cobrar</button> <button class="btn ok peq" data-receber-tudo>Receber tudo</button></div></div>
        <div class="ent-lista oculto"><table class="t"><tr><th>#</th><th>Data</th><th>Itens</th><th class="num">Valor</th><th></th></tr>
          ${d.peds.map((p) => `<tr data-p="${p.id}"><td>#${p.numero}</td><td>${dataBR(p.criado_em).slice(0, 5)} ${hora(p.criado_em)}</td><td>${esc((p.itens || []).map((i) => `${i.quantidade}x ${i.nome}`).join(", "))}</td><td class="num">${brl(p.total)}</td>
            <td style="white-space:nowrap"><button class="btn sec peq" data-ass>✍ Assinatura</button> <button class="btn sec peq" data-receber-um>Receber</button></td></tr>`).join("")}</table></div></div>`).join("")
        : `<p class="vazio">Ninguém devendo 🎉</p>`}
      <p class="muted" style="margin-bottom:0">O fiado é lançado na tela <b>Lançar pedido</b>, forma de pagamento <b>📝 Fiado</b>: o cliente assina na tela e a assinatura sai no cupom.</p></div>
    <div class="caixa"><h2>⭐ Clientes especiais</h2>
      <p class="muted" style="margin-top:0">Pagam uma taxa de entrega diferente da do bairro. Vale no <b>Lançar pedido</b> e também quando eles pedem pelo cardápio (o cliente não vê esta lista). Deixe a taxa vazia para usar a do bairro.</p>
      <table class="t"><tr><th>Nome</th><th>WhatsApp</th><th class="num">Taxa de entrega</th><th>Fiado</th><th class="num">Limite fiado</th><th>Observação</th><th></th></tr>
      ${esp.map((c) => `<tr data-esp="${esc(c.telefone)}"><td><b>${esc(c.nome)}</b></td><td>${esc(foneBonito(c.telefone))}</td><td class="num">${c.taxa_entrega == null ? `<span class="muted">do bairro</span>` : brl(c.taxa_entrega)}</td>
        <td>${c.permite_fiado ? "✓ pode" : "✗ não"}</td><td class="num">${c.limite_fiado == null ? "—" : brl(c.limite_fiado)}</td><td>${esc(c.obs || "")}</td>
        <td style="white-space:nowrap"><button class="btn sec peq" data-edit-esp>Editar</button> <button class="btn perigo peq" data-apagar-esp>×</button></td></tr>`).join("") || `<tr><td colspan="7" class="vazio">Nenhum cliente especial ainda</td></tr>`}</table></div>
    ${(recebidos || []).length ? `<div class="caixa"><h2>Recebidos (30 dias)</h2><table class="t"><tr><th>Quando</th><th>#</th><th>Cliente</th><th>Como</th><th class="num">Valor</th></tr>
      ${recebidos.map((p) => `<tr><td>${dataBR(p.fiado_pago_em).slice(0, 5)} ${hora(p.fiado_pago_em)}</td><td>#${p.numero}</td><td>${esc(p.cliente_nome)}</td><td>${esc(NOMES_PAGAMENTO[p.fiado_pago_como] || p.fiado_pago_como || "")}</td><td class="num">${brl(p.total)}</td></tr>`).join("")}</table></div>` : ""}`;

  const dev = (el) => fiadoAberto.get(el.closest("[data-tel]").dataset.tel);
  C().querySelectorAll("[data-ver-dev]").forEach((b) => b.onclick = () => { const l = b.closest(".devedor").querySelector(".ent-lista"); l.classList.toggle("oculto"); b.textContent = l.classList.contains("oculto") ? "Ver" : "Esconder"; });
  C().querySelectorAll("[data-ass]").forEach((b) => b.onclick = () => { const d = dev(b); verAssinatura(d.peds.find((p) => p.id === b.closest("[data-p]").dataset.p)); });
  C().querySelectorAll("[data-receber-tudo]").forEach((b) => b.onclick = async () => { const d = dev(b); if (await receberFiado(d.peds, d.nome)) telaFiado(); });
  C().querySelectorAll("[data-receber-um]").forEach((b) => b.onclick = async () => { const d = dev(b); if (await receberFiado([d.peds.find((p) => p.id === b.closest("[data-p]").dataset.p)], d.nome)) telaFiado(); });
  C().querySelectorAll("[data-cobrar]").forEach((b) => b.onclick = () => {
    const d = dev(b);
    const msg = [`Olá, ${d.nome.split(" ")[0]}! Aqui é da ${loja.nome} 😊`, `Segue a sua conta do fiado:`, "", ...d.peds.map((p) => `• ${dataBR(p.criado_em).slice(0, 5)} — pedido #${p.numero}: ${brl(p.total)}`), "", `*Total: ${brl(d.total)}*`].join("\n");
    window.open(`https://wa.me/${foneWhats(d.tel)}?text=${encodeURIComponent(msg)}`, "_blank");
  });
  const editar = async (c) => {
    const r = await formulario({ titulo: c ? "Editar cliente especial" : "Novo cliente especial", campos: [
      { nome: "nome", rotulo: "Nome", valor: c?.nome || "", placeholder: "Ex.: Dona Maria" },
      { nome: "telefone", rotulo: "WhatsApp", tipo: "tel", valor: c?.telefone || "", placeholder: "(43) 99999-9999", dica: "É pelo número que o sistema reconhece o cliente." },
      { nome: "taxa", rotulo: "Taxa de entrega especial", tipo: "number", prefixo: "R$", opcional: true, valor: c?.taxa_entrega == null ? "" : String(c.taxa_entrega).replace(".", ","), placeholder: "vazio = taxa do bairro · 0 = grátis" },
      { nome: "fiado", rotulo: "Fiado", tipo: "select", valor: c && !c.permite_fiado ? "nao" : "sim", opcoes: [["sim", "Pode comprar fiado"], ["nao", "Não pode comprar fiado"]] },
      { nome: "limite", rotulo: "Limite do fiado", tipo: "number", prefixo: "R$", opcional: true, valor: c?.limite_fiado == null ? "" : String(c.limite_fiado).replace(".", ","), placeholder: "vazio = sem limite" },
      { nome: "obs", rotulo: "Observação (só vocês veem)", opcional: true, valor: c?.obs || "" }], botao: "Salvar" });
    if (!r) return;
    const tel = soDigitos(r.telefone);
    if (tel.length < 10) return aviso("WhatsApp com DDD", "erro");
    const taxa = r.taxa, limite = r.limite;
    if ((taxa != null && !(taxa >= 0)) || (limite != null && !(limite >= 0))) return aviso("Valor inválido", "erro");
    const reg = { telefone: tel, nome: r.nome.trim(), taxa_entrega: taxa, limite_fiado: limite, permite_fiado: r.fiado !== "nao", obs: (r.obs || "").trim() || null };
    if (c && c.telefone !== tel) await sb.from("clientes_especiais").delete().eq("telefone", c.telefone);
    const { error } = await sb.from("clientes_especiais").upsert(reg);
    if (error) return aviso(error.message, "erro");
    aviso("Cliente especial salvo", "ok"); telaFiado();
  };
  $("#novoEsp").onclick = () => editar(null);
  C().querySelectorAll("[data-edit-esp]").forEach((b) => b.onclick = () => editar(especiais.get(b.closest("[data-esp]").dataset.esp)));
  C().querySelectorAll("[data-apagar-esp]").forEach((b) => b.onclick = async () => {
    const c = especiais.get(b.closest("[data-esp]").dataset.esp);
    if (!(await confirmar(`Tirar ${esc(c.nome)} dos especiais?`, "Os pedidos e o fiado dele continuam registrados.", { botao: "Tirar", perigo: true }))) return;
    const { error } = await sb.from("clientes_especiais").delete().eq("telefone", c.telefone); if (error) return aviso(error.message, "erro");
    telaFiado();
  });
}

// ======================================================================
// Fechamento de caixa (loja + entregadores) — impresso
// ======================================================================
const fech = { dia: "" };
const lerFechAuto = () => { try { return localStorage.getItem("fechAuto") || ""; } catch { return ""; } };
const diaISO = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

async function dadosFechamento(diaStr) {
  const [y, m, d] = diaStr.split("-").map(Number);
  const ini = new Date(y, m - 1, d), fim = new Date(y, m - 1, d + 1);
  await carregarEntregadores();
  const [pr, fr] = await Promise.all([
    buscarTodos(() => sb.from("pedidos").select("id,numero,criado_em,status,canal,tipo,subtotal,taxa_entrega,desconto,total,pagamento,pagamento_status,entregador_id,fiado_pago_em")
      .gte("criado_em", ini.toISOString()).lt("criado_em", fim.toISOString()).order("criado_em")),
    sb.from("pedidos").select("id,numero,cliente_nome,total,fiado_pago_como").eq("pagamento", "fiado").gte("fiado_pago_em", ini.toISOString()).lt("fiado_pago_em", fim.toISOString()),
  ]);
  if (fr.error) throw fr.error;
  const validos = pr.filter((p) => !["cancelado", "aguardando_pagamento"].includes(p.status));
  const cancelados = pr.filter((p) => p.status === "cancelado");
  const soma = (a, f = "total") => a.reduce((s, p) => s + num(p[f]), 0);
  const porPag = {}; for (const p of validos) { const x = porPag[p.pagamento] || (porPag[p.pagamento] = { n: 0, v: 0 }); x.n++; x.v += num(p.total); }
  const porCanal = {}; for (const p of validos) { const k = CANAIS[p.canal]?.nome || p.canal; const x = porCanal[k] || (porCanal[k] = { n: 0, v: 0 }); x.n++; x.v += num(p.total); }
  const fiadoRec = {}; for (const p of fr.data || []) { const x = fiadoRec[p.fiado_pago_como] || (fiadoRec[p.fiado_pago_como] = { n: 0, v: 0 }); x.n++; x.v += num(p.total); }
  const entregas = validos.filter((p) => p.tipo === "entrega");
  const cobrar = (p) => p.pagamento_status !== "pago" && p.pagamento !== "pago_app" && p.pagamento !== "fiado";
  const ents = entregadores.map((e) => {
    const ps = entregas.filter((p) => p.entregador_id === e.id);
    return { e, n: ps.length, taxas: soma(ps, "taxa_entrega"), fixo: num(e.valor_fixo), porEnt: num(e.valor_por_entrega),
      dinheiro: soma(ps.filter((p) => cobrar(p) && p.pagamento === "dinheiro")), cartao: soma(ps.filter((p) => cobrar(p) && p.pagamento === "cartao_entrega")) };
  });
  const semEnt = entregas.filter((p) => !p.entregador_id || !entregadores.some((e) => e.id === p.entregador_id)).length;
  return { diaStr, ini, validos, cancelados, porPag, porCanal, fiadoRec, fiadoRecList: fr.data || [], ents, semEnt,
    fat: soma(validos), sub: soma(validos, "subtotal"), taxas: soma(validos, "taxa_entrega"), desc: soma(validos, "desconto"), nEntregas: entregas.length,
    fiadoDado: soma(validos.filter((p) => p.pagamento === "fiado")) };
}
// trabalhou = recebe o fixo do dia (padrão: quem fez entrega)
// o entregador fica com as taxas de entrega dos pedidos dele + fixo do dia (+ extra por entrega, se houver)
const pagoEntregador = (x, trabalhou) => (trabalhou ? x.fixo : 0) + x.taxas + x.n * x.porEnt;

function imprimirFechamento(D, { trabalharam, contado = null } = {}) {
  const { papel } = confImp(), larg = areaUtil();
  const ln = (a, b, cls = "") => `<div class="ln ${cls}"><span>${a}</span><span>${b}</span></div>`;
  const ord = ["dinheiro", "cartao_entrega", "pix_entrega", "pix_online", "cartao_online", "pago_app", "fiado"];
  const pags = Object.entries(D.porPag).sort((a, b) => ord.indexOf(a[0]) - ord.indexOf(b[0]));
  const trab = (x) => trabalharam ? trabalharam.has(x.e.id) : x.n > 0;
  const ents = D.ents.filter((x) => x.n || trab(x));
  const totEnt = ents.reduce((s, x) => s + pagoEntregador(x, trab(x)), 0);
  const dinVendas = D.porPag.dinheiro?.v || 0, dinFiado = D.fiadoRec.dinheiro?.v || 0;
  const esperado = dinVendas + dinFiado - totEnt;
  const agora = new Date();
  const w = quadroImpressao(papel); w.document.open();
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Fechamento ${dataBR(D.ini)}</title><style>
    @page { size: ${papel}mm auto; margin: 2mm; } * { box-sizing: border-box; }
    body { margin: 0; width: ${larg}mm; font: ${papel === "58" ? 11.5 : 12.5}px/1.35 Arial, Helvetica, sans-serif; color: #000; }
    h1 { font-size: 1.35em; text-align: center; margin: 0; } .c { text-align: center; }
    .t { font-weight: 900; font-size: .9em; letter-spacing: .12em; border-bottom: 2px solid #000; margin: 3mm 0 1mm; }
    .ln { display: flex; justify-content: space-between; gap: 2mm; padding: .4mm 0; } .ln span:last-child { white-space: nowrap; }
    .ln.d { border-bottom: 1px dotted #888; } .tot { font-weight: 900; font-size: 1.15em; border-top: 1.5px solid #000; margin-top: .8mm; padding-top: .8mm; }
    .sub { padding-left: 3mm; font-size: .92em; } .ent { border: 1px solid #000; padding: 1.2mm; margin-top: 1.5mm; }
    .grande { font-size: 1.3em; font-weight: 900; } .ass { margin-top: 8mm; text-align: center; border-top: 1px solid #000; font-size: .9em; }
  </style></head><body>
    <h1>FECHAMENTO DE CAIXA</h1><div class="c"><b>${esc(loja.nome)}</b><br>${DIAS[D.ini.getDay()]}, ${dataBR(D.ini)}<br><small>impresso ${dataBR(agora)} ${hora(agora)}</small></div>
    <div class="t">LOJA</div>
    ${ln("Pedidos", D.validos.length)}${ln("Produtos", brl(D.sub))}${ln(`Taxas de entrega (${D.nEntregas})`, brl(D.taxas))}${D.desc ? ln("Descontos", "−" + brl(D.desc)) : ""}
    ${ln("FATURAMENTO", brl(D.fat), "tot")}${ln("Ticket médio", brl(D.validos.length ? D.fat / D.validos.length : 0))}
    ${D.cancelados.length ? ln(`Cancelados (${D.cancelados.length})`, brl(D.cancelados.reduce((s, p) => s + num(p.total), 0))) : ""}
    <div class="t">FORMAS DE PAGAMENTO</div>
    ${pags.map(([k, x]) => ln(`${esc(NOMES_PAGAMENTO[k] || k)} (${x.n})`, brl(x.v), "d")).join("") || ln("—", "")}
    <div class="t">CANAIS</div>
    ${Object.entries(D.porCanal).map(([k, x]) => ln(`${esc(k)} (${x.n})`, brl(x.v), "d")).join("") || ln("—", "")}
    <div class="t">FIADO</div>
    ${ln("Vendido no fiado hoje", brl(D.fiadoDado))}
    ${Object.keys(D.fiadoRec).length ? Object.entries(D.fiadoRec).map(([k, x]) => ln(`Recebido · ${esc(NOMES_PAGAMENTO[k] || k)} (${x.n})`, brl(x.v))).join("") : ln("Recebido hoje", brl(0))}
    <div class="t">ENTREGADORES</div>
    ${ents.map((x) => `<div class="ent"><b>${esc(x.e.nome)}</b>
      ${ln(`Taxas de ${x.n} entrega${x.n === 1 ? "" : "s"}`, brl(x.taxas), "sub")}
      ${x.porEnt ? ln(`Extra ${x.n} × ${brl(x.porEnt)}`, brl(x.n * x.porEnt), "sub") : ""}
      ${ln("Fixo do dia", trab(x) ? brl(x.fixo) : "—", "sub")}
      ${ln("A RECEBER", brl(pagoEntregador(x, trab(x))), "tot")}
      ${x.dinheiro || x.cartao ? `<div class="sub">Trouxe: ${x.dinheiro ? "💵 " + brl(x.dinheiro) : ""}${x.dinheiro && x.cartao ? " · " : ""}${x.cartao ? "💳 maquininha " + brl(x.cartao) : ""}</div>` : ""}
      <div class="ass">${esc(x.e.nome)}</div></div>`).join("") || `<div class="c">Nenhuma entrega</div>`}
    ${D.semEnt ? `<div class="c" style="margin-top:1mm">⚠ ${D.semEnt} entrega(s) sem entregador escolhido</div>` : ""}
    ${ents.length ? ln("TOTAL ENTREGADORES", brl(totEnt), "tot") : ""}
    <div class="t">DINHEIRO NO CAIXA</div>
    ${ln("Vendas em dinheiro", brl(dinVendas))}${dinFiado ? ln("Fiado recebido em dinheiro", brl(dinFiado)) : ""}${totEnt ? ln("Pago aos entregadores", "−" + brl(totEnt)) : ""}
    ${ln("ESPERADO NA GAVETA", brl(esperado), "tot")}
    ${contado != null ? `${ln("Contado", brl(contado))}${ln(contado - esperado >= 0 ? "SOBRA" : "FALTA", brl(Math.abs(contado - esperado)), "grande")}` : ""}
    <div class="c" style="font-size:.85em;margin-top:1mm">(sem contar o troco que já estava na gaveta)</div>
    <div class="ass" style="margin-top:12mm">Responsável</div>
  </body></html>`);
  w.document.close(); mandarParaImpressora(w).catch(avisarImp);
}

async function telaFechamento() {
  if (!fech.dia) fech.dia = diaISO(new Date());
  C().innerHTML = `<div class="topo-pag">${botaoMenu()}<h1>Fechamento de caixa</h1><input type="date" class="campo" id="fcDia" style="width:auto" value="${fech.dia}"></div><div id="fcCorpo"><p class="muted">Carregando…</p></div>`;
  $("#fcDia").onchange = (e) => { fech.dia = e.target.value || diaISO(new Date()); telaFechamento(); };
  let D;
  try { D = await dadosFechamento(fech.dia); } catch (e) { $("#fcCorpo").innerHTML = `<p class="erro">${esc(e.message)}</p>`; return; }
  const trabalharam = new Set(D.ents.filter((x) => x.n > 0).map((x) => x.e.id));
  const ativos = D.ents.filter((x) => x.n || x.e.ativo);
  const auto = lerFechAuto();
  const desenhar = () => {
    const totEnt = ativos.reduce((s, x) => s + pagoEntregador(x, trabalharam.has(x.e.id)), 0);
    const din = (D.porPag.dinheiro?.v || 0) + (D.fiadoRec.dinheiro?.v || 0);
    $("#fcCorpo").innerHTML = `<div class="kpis">
        <div class="kpi"><span>Faturamento</span><b>${brl(D.fat)}</b><small>${D.validos.length} pedidos</small></div>
        <div class="kpi"><span>Entregadores (a pagar)</span><b>${brl(totEnt)}</b><small>${D.nEntregas} entregas</small></div>
        <div class="kpi"><span>Fiado</span><b>${brl(D.fiadoDado)}</b><small>recebido ${brl(Object.values(D.fiadoRec).reduce((s, x) => s + x.v, 0))}</small></div>
        <div class="kpi"><span>Esperado na gaveta (dinheiro)</span><b>${brl(din - totEnt)}</b><small>vendas + fiado em dinheiro − entregadores</small></div></div>
      <div class="grade2" style="gap:1rem">
        <div class="caixa"><h2>Formas de pagamento</h2>${barrasH(Object.entries(D.porPag).map(([k, x]) => ({ k: NOMES_PAGAMENTO[k] || k, v: x.v, extra: `${x.n} pedidos` })).sort((a, b) => b.v - a.v))}</div>
        <div class="caixa"><h2>Canais</h2>${barrasH(Object.entries(D.porCanal).map(([k, x]) => ({ k, v: x.v, extra: `${x.n} pedidos` })).sort((a, b) => b.v - a.v))}</div></div>
      <div class="caixa"><h2>🛵 Entregadores</h2>
        <table class="t"><tr><th>Trabalhou</th><th>Entregador</th><th class="num">Entregas</th><th class="num">Taxas</th><th class="num">Fixo</th><th class="num">A receber</th><th class="num">Trouxe</th></tr>
        ${ativos.map((x) => `<tr><td><input type="checkbox" data-trab="${x.e.id}" ${trabalharam.has(x.e.id) ? "checked" : ""}></td><td><b>${esc(x.e.nome)}</b></td><td class="num">${x.n}</td>
          <td class="num">${brl(x.taxas)}${x.porEnt ? ` <small class="muted">+ ${brl(x.n * x.porEnt)} extra</small>` : ""}</td><td class="num">${trabalharam.has(x.e.id) ? brl(x.fixo) : "—"}</td>
          <td class="num"><b>${brl(pagoEntregador(x, trabalharam.has(x.e.id)))}</b></td><td class="num">${x.dinheiro ? "💵 " + brl(x.dinheiro) : ""}${x.cartao ? " 💳 " + brl(x.cartao) : ""}</td></tr>`).join("")
          || `<tr><td colspan="7" class="vazio">Nenhum entregador</td></tr>`}</table>
        ${D.semEnt ? `<p class="erro" style="margin:.5rem 0 0">⚠ ${D.semEnt} entrega(s) sem entregador escolhido — não entram na conta de ninguém.</p>` : ""}
        <p class="muted" style="margin-bottom:0">O entregador fica com as <b>taxas de entrega</b> dos pedidos dele + o <b>fixo do dia</b> (cadastrado na aba <b>Entregadores</b>). Marque quem trabalhou para somar o fixo.</p></div>
      <div class="caixa"><h2>🖨 Imprimir</h2>
        <div style="display:flex;gap:.6rem;flex-wrap:wrap;align-items:end">
          <div><label class="rot">Dinheiro contado na gaveta <span class="muted">(opcional)</span></label><input class="campo curto" id="fcContado" inputmode="decimal" placeholder="0,00"></div>
          <button class="btn grande" id="fcImprimir">🖨 Fechar caixa e imprimir</button></div>
        <hr style="border:0;border-top:1px solid var(--linha);margin:1rem 0">
        <label class="check"><input type="checkbox" id="fcAuto" ${auto ? "checked" : ""}> Imprimir sozinho todo dia neste computador às</label>
        <input type="time" class="campo" id="fcHora" style="width:auto" value="${auto || "15:00"}">
        <p class="muted" style="margin-bottom:0">Funciona com o painel aberto neste computador (sai uma vez por dia; se o painel abrir depois do horário, imprime assim que abrir). Os entregadores que entram no fixo são os que fizeram entrega.</p></div>`;
    C().querySelectorAll("[data-trab]").forEach((c) => c.onchange = () => { c.checked ? trabalharam.add(c.dataset.trab) : trabalharam.delete(c.dataset.trab); desenhar(); });
    $("#fcImprimir").onclick = () => {
      const v = $("#fcContado").value.trim(), contado = v ? Number(v.replace(/\./g, "").replace(",", ".")) : null;
      imprimirFechamento(D, { trabalharam, contado: Number.isFinite(contado) ? contado : null });
    };
    const salvarAuto = () => { try { localStorage.setItem("fechAuto", $("#fcAuto").checked ? ($("#fcHora").value || "15:00") : ""); if ($("#fcAuto").checked) localStorage.setItem("fechFeito", diaISO(new Date()) + (agoraHHMM() >= $("#fcHora").value ? "" : "x")); } catch {} aviso($("#fcAuto").checked ? `Vai imprimir sozinho às ${$("#fcHora").value}` : "Impressão automática desligada", "ok"); };
    $("#fcAuto").onchange = salvarAuto; $("#fcHora").onchange = () => { if ($("#fcAuto").checked) salvarAuto(); };
  };
  desenhar();
}
const agoraHHMM = () => { const d = new Date(); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
// confere a cada minuto se já é hora do fechamento automático
async function conferirFechamentoAuto() {
  const h = lerFechAuto(); if (!h || !loja) return;
  if (!logado) return;
  const hoje = diaISO(new Date());
  let feito = ""; try { feito = localStorage.getItem("fechFeito") || ""; } catch {}
  if (feito === hoje || agoraHHMM() < h) return;
  try { localStorage.setItem("fechFeito", hoje); } catch {}
  try { imprimirFechamento(await dadosFechamento(hoje)); aviso("🖨 Fechamento de caixa impresso", "ok"); }
  catch (e) { try { localStorage.setItem("fechFeito", ""); } catch {} console.error(e); }
}
setInterval(conferirFechamentoAuto, 60000);

// ======================================================================
// Entregadores
// ======================================================================
const perEnt = { tipo: "hoje", dia: "", mes: "" };
function intervaloEnt() {
  const h = hoje0(), d = (n) => { const x = new Date(h); x.setDate(x.getDate() + n); return x; };
  const mesIni = (y, m) => new Date(y, m, 1);
  const nomeMes = (dt) => dt.toLocaleDateString("pt-BR", { month: "long", year: "numeric" });
  switch (perEnt.tipo) {
    case "ontem": return [d(-1), h, "Ontem, " + dataBR(d(-1))];
    case "mes": return [mesIni(h.getFullYear(), h.getMonth()), d(1), "Este mês (" + nomeMes(h) + ")"];
    case "mespassado": { const a = mesIni(h.getFullYear(), h.getMonth() - 1); return [a, mesIni(h.getFullYear(), h.getMonth()), nomeMes(a)]; }
    case "dia": { if (!perEnt.dia) return [h, d(1), "Hoje"]; const [y, m, dd] = perEnt.dia.split("-").map(Number); const a = new Date(y, m - 1, dd); const b = new Date(y, m - 1, dd + 1); return [a, b, dataBR(a)]; }
    case "escolhermes": { if (!perEnt.mes) return [mesIni(h.getFullYear(), h.getMonth()), d(1), nomeMes(h)]; const [y, m] = perEnt.mes.split("-").map(Number); const a = mesIni(y, m - 1); return [a, mesIni(y, m), nomeMes(a)]; }
    default: return [h, d(1), "Hoje, " + dataBR(h)];
  }
}
async function telaEntregadores() {
  await carregarEntregadores();
  const [de, ate, rotulo] = intervaloEnt();
  C().innerHTML = `<div class="topo-pag">${botaoMenu()}<h1>Entregadores</h1><button class="btn" id="novoEnt">+ Entregador</button></div>
    <div class="caixa">
      <div class="chips periodo-ent">${[["hoje", "Hoje"], ["ontem", "Ontem"], ["mes", "Este mês"], ["mespassado", "Mês passado"]].map(([v, t]) => `<button data-pe="${v}" class="${perEnt.tipo === v ? "ativo" : ""}">${t}</button>`).join("")}
        <label class="chip-data ${perEnt.tipo === "dia" ? "ativo" : ""}">📅 Dia <input type="date" id="peDia" value="${perEnt.dia}"></label>
        <label class="chip-data ${perEnt.tipo === "escolhermes" ? "ativo" : ""}">🗓 Mês <input type="month" id="peMes" value="${perEnt.mes}"></label></div>
      <h2 style="margin:.8rem 0 0">${esc(rotulo)}</h2></div>
    <div id="entRel"><p class="muted">Carregando…</p></div>
    <div class="caixa"><h2>Cadastro</h2><table class="t"><tr><th>Nome</th><th>WhatsApp</th><th>Fixo por dia</th><th>Extra por entrega</th><th>Ativo</th><th></th></tr>
    ${entregadores.map((e) => `<tr data-e="${e.id}">
      <td><input class="campo" data-c="nome" value="${esc(e.nome)}"></td><td><input class="campo" data-c="telefone" value="${esc(e.telefone)}" placeholder="43999999999"></td>
      <td><input class="campo curto" data-c="valor_fixo" inputmode="decimal" value="${num(e.valor_fixo) ? String(num(e.valor_fixo).toFixed(2)).replace(".", ",") : ""}" placeholder="0,00"></td>
      <td><input class="campo curto" data-c="valor_por_entrega" inputmode="decimal" value="${num(e.valor_por_entrega) ? String(num(e.valor_por_entrega).toFixed(2)).replace(".", ",") : ""}" placeholder="0,00"></td>
      <td><input type="checkbox" data-c="ativo" ${e.ativo ? "checked" : ""}></td>
      <td style="white-space:nowrap"><button class="btn sec peq" data-salvar>Salvar</button> ${e.token ? `<button class="btn sec peq" data-link title="Copiar o link do entregador">🔗 Link</button> ${e.telefone ? `<button class="btn peq" data-link-zap>📲 Enviar link</button>` : ""}` : ""} <button class="btn perigo peq" data-apagar>×</button></td></tr>`).join("") || `<tr><td colspan="6" class="vazio">Cadastre seus entregadores para escolher quem leva cada pedido.</td></tr>`}
    </table><p class="muted" style="margin-bottom:0">💰 O entregador ganha as <b>taxas de entrega</b> dos pedidos dele + o <b>fixo por dia</b> (conta nos dias em que ele fez entrega). <b>Extra por entrega</b> é opcional — deixe vazio se não tiver. Entra no <b>Fechamento de caixa</b> e no resumo abaixo.
      <br>Só entram na conta do entregador os pedidos em que ele foi escolhido no card do pedido.
      <br>🔗 <b>Link do entregador:</b> ele abre no celular, vê as entregas dele, avisa que saiu e <b>finaliza com o código</b> que o cliente recebe. Não precisa de senha — não compartilhe o link com outras pessoas.</p></div>`;

  C().querySelectorAll("[data-pe]").forEach((b) => b.onclick = () => { perEnt.tipo = b.dataset.pe; telaEntregadores(); });
  const linkEnt = (e) => new URL(`entregador.html?t=${e.token}`, location.href).href;
  C().querySelectorAll("[data-link]").forEach((b) => b.onclick = async () => {
    const e = entregadores.find((x) => x.id === b.closest("[data-e]").dataset.e);
    try { await navigator.clipboard.writeText(linkEnt(e)); aviso("Link copiado", "ok"); } catch { prompt("Copie o link:", linkEnt(e)); }
  });
  C().querySelectorAll("[data-link-zap]").forEach((b) => b.onclick = () => {
    const e = entregadores.find((x) => x.id === b.closest("[data-e]").dataset.e);
    const msg = `Olá, ${e.nome.split(" ")[0]}! Este é o seu link de entregas da ${loja.nome} 🛵\n${linkEnt(e)}\n\nAbra no celular: lá aparecem as suas entregas, o botão "Saí para entrega" e o campo para finalizar com o código que o cliente passar.`;
    window.open(`https://wa.me/${foneWhats(e.telefone)}?text=${encodeURIComponent(msg)}`, "_blank");
  });
  $("#peDia").onchange = (e) => { perEnt.dia = e.target.value; perEnt.tipo = "dia"; telaEntregadores(); };
  $("#peMes").onchange = (e) => { perEnt.mes = e.target.value; perEnt.tipo = "escolhermes"; telaEntregadores(); };

  let peds = [];
  try {
    peds = await buscarTodos(() => sb.from("pedidos").select("id,numero,criado_em,cliente_nome,bairro,endereco,total,taxa_entrega,pagamento,pagamento_status,entregador_id,status")
      .eq("tipo", "entrega").neq("status", "cancelado").gte("criado_em", de.toISOString()).lt("criado_em", ate.toISOString()).order("criado_em"));
  } catch (e) { $("#entRel").innerHTML = `<p class="erro">${esc(e.message)}</p>`; return; }
  const cobrar = (p) => p.pagamento_status !== "pago" && p.pagamento !== "pago_app";
  const grupos = [...entregadores.map((e) => ({ e, ps: peds.filter((p) => p.entregador_id === e.id) })),
    { e: { id: "", nome: "Sem entregador escolhido", telefone: "" }, ps: peds.filter((p) => !p.entregador_id || !entregadores.some((x) => x.id === p.entregador_id)) }]
    .filter((g) => g.e.id || g.ps.length);
  const ganho = (e, ps) => { const dias = new Set(ps.map((p) => dataBR(p.criado_em))).size; return { dias, valor: dias * num(e.valor_fixo) + ps.reduce((s, p) => s + num(p.taxa_entrega), 0) + ps.length * num(e.valor_por_entrega) }; };
  const resumo = (ps) => ({ n: ps.length, total: ps.reduce((s, p) => s + num(p.total), 0), taxas: ps.reduce((s, p) => s + num(p.taxa_entrega), 0),
    dinheiro: ps.filter((p) => cobrar(p) && p.pagamento === "dinheiro").reduce((s, p) => s + num(p.total), 0),
    cartao: ps.filter((p) => cobrar(p) && p.pagamento === "cartao_entrega").reduce((s, p) => s + num(p.total), 0) });
  const geral = resumo(peds);
  const varios = perEnt.tipo === "mes" || perEnt.tipo === "mespassado" || perEnt.tipo === "escolhermes";
  $("#entRel").innerHTML = `<div class="kpis"><div class="kpi"><span>Entregas</span><b>${geral.n}</b></div><div class="kpi"><span>Valor dos pedidos</span><b>${brl(geral.total)}</b></div>
      <div class="kpi"><span>Taxas de entrega</span><b>${brl(geral.taxas)}</b></div><div class="kpi"><span>Recebido na entrega</span><b>${brl(geral.dinheiro + geral.cartao)}</b><small>💵 ${brl(geral.dinheiro)} · 💳 ${brl(geral.cartao)}</small></div></div>
    ${grupos.map((g) => { const r = resumo(g.ps); return `<div class="caixa ent-card ${g.e.id ? "" : "sem-ent"}" data-ent="${g.e.id}">
      <div class="ent-topo"><div><h2 style="margin:0">${g.e.id ? "🛵 " : "⚠ "}${esc(g.e.nome)}</h2>
        <span class="muted">${r.n} entrega${r.n === 1 ? "" : "s"} · pedidos ${brl(r.total)} · taxas <b>${brl(r.taxas)}</b>${g.e.id ? ` · <b style="color:var(--ok)">a receber ${brl(ganho(g.e, g.ps).valor)}</b>` : ""}${r.dinheiro ? ` · 💵 dinheiro ${brl(r.dinheiro)}` : ""}${r.cartao ? ` · 💳 maquininha ${brl(r.cartao)}` : ""}</span></div>
        <div class="acs">${r.n ? `<button class="btn sec peq" data-ver>Ver pedidos</button>` : ""}${g.e.telefone && r.n ? `<button class="btn sec peq" data-zap>💬 Mandar resumo</button>` : ""}${r.n ? `<button class="btn sec peq" data-imp>🖨</button>` : ""}</div></div>
      <div class="ent-lista oculto">${varios ? porDia(g.ps) : ""}<table class="t"><tr><th>#</th><th>${varios ? "Data" : "Hora"}</th><th>Cliente</th><th>Bairro</th><th>Pagamento</th><th class="num">Taxa</th><th class="num">Total</th></tr>
        ${g.ps.map((p) => `<tr><td>#${p.numero}</td><td>${varios ? dataBR(p.criado_em).slice(0, 5) + " " : ""}${hora(p.criado_em)}</td><td>${esc(p.cliente_nome)}</td><td>${esc(p.bairro || "—")}</td>
          <td>${cobrar(p) ? esc(NOMES_PAGAMENTO[p.pagamento] || p.pagamento) : `<span class="badge ok">pago</span>`}</td><td class="num">${brl(p.taxa_entrega)}</td><td class="num">${brl(p.total)}</td></tr>`).join("")}</table></div></div>`; }).join("")
    || `<p class="vazio">Nenhuma entrega neste período.</p>`}`;

  function porDia(ps) {
    const m = new Map(); ps.forEach((p) => { const k = dataBR(p.criado_em); const x = m.get(k) || { n: 0, t: 0 }; x.n++; x.t += num(p.taxa_entrega); m.set(k, x); });
    return `<div class="por-dia">${[...m.entries()].map(([k, x]) => `<span><b>${k.slice(0, 5)}</b> ${x.n} ent. · ${brl(x.t)}</span>`).join("")}</div>`;
  }
  const grupoDe = (el) => grupos.find((g) => g.e.id === el.closest("[data-ent]").dataset.ent);
  C().querySelectorAll("[data-ver]").forEach((b) => b.onclick = () => { const l = b.closest(".ent-card").querySelector(".ent-lista"); l.classList.toggle("oculto"); b.textContent = l.classList.contains("oculto") ? "Ver pedidos" : "Esconder"; });
  const textoResumo = (g) => {
    const r = resumo(g.ps);
    return [`🛵 *Resumo de entregas — ${g.e.nome}*`, rotulo, "", ...g.ps.map((p) => `#${p.numero} ${varios ? dataBR(p.criado_em).slice(0, 5) + " " : ""}${hora(p.criado_em)} · ${p.bairro || ""} · taxa ${brl(p.taxa_entrega)}${cobrar(p) ? ` · cobrar ${brl(p.total)} (${NOMES_PAGAMENTO[p.pagamento]})` : ""}`),
      "", `*Entregas:* ${r.n}`, `*Total de taxas:* ${brl(r.taxas)}`, `*A receber:* ${brl(ganho(g.e, g.ps).valor)} (taxas ${brl(r.taxas)}${num(g.e.valor_fixo) ? ` + fixo ${ganho(g.e, g.ps).dias} dia(s) × ${brl(g.e.valor_fixo)}` : ""}${num(g.e.valor_por_entrega) ? ` + extra ${r.n} × ${brl(g.e.valor_por_entrega)}` : ""})`, r.dinheiro ? `*Dinheiro recebido:* ${brl(r.dinheiro)}` : "", r.cartao ? `*Maquininha:* ${brl(r.cartao)}` : ""].filter((x, i, a) => x !== "" || a[i - 1] !== "").join("\n");
  };
  C().querySelectorAll("[data-zap]").forEach((b) => b.onclick = () => { const g = grupoDe(b); window.open(`https://wa.me/${foneWhats(g.e.telefone)}?text=${encodeURIComponent(textoResumo(g))}`, "_blank"); });
  C().querySelectorAll("[data-imp]").forEach((b) => b.onclick = () => {
    const g = grupoDe(b), r = resumo(g.ps);
    const w = quadroImpressao(confImp().papel); w.document.open();
    const larg = areaUtil();
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Entregas ${esc(g.e.nome)}</title><style>@page{margin:2mm}body{width:${larg}mm;margin:0;font:12px/1.35 Arial,sans-serif}
      h1{font-size:16px;margin:0;text-align:center}.c{text-align:center}.ln{display:flex;justify-content:space-between;border-bottom:1px dotted #888;padding:1mm 0}.tot{font-weight:900;font-size:14px;border-top:2px solid #000;margin-top:2mm;padding-top:1mm}</style></head>
      <body><h1>ENTREGAS — ${esc(g.e.nome.toUpperCase())}</h1><div class="c">${esc(rotulo)}</div><br>
      ${g.ps.map((p) => `<div class="ln"><span>#${p.numero} ${varios ? dataBR(p.criado_em).slice(0, 5) : hora(p.criado_em)} ${esc(p.bairro || "")}</span><span>${brl(p.taxa_entrega)}</span></div>`).join("")}
      <div class="ln tot"><span>${r.n} entregas · TAXAS</span><span>${brl(r.taxas)}</span></div>
      ${num(g.e.valor_fixo) ? `<div class="ln"><span>Fixo ${ganho(g.e, g.ps).dias} dia(s) × ${brl(g.e.valor_fixo)}</span><span>${brl(ganho(g.e, g.ps).dias * num(g.e.valor_fixo))}</span></div>` : ""}
      ${num(g.e.valor_por_entrega) ? `<div class="ln"><span>Extra ${r.n} × ${brl(g.e.valor_por_entrega)}</span><span>${brl(r.n * num(g.e.valor_por_entrega))}</span></div>` : ""}
      ${g.e.id ? `<div class="ln tot"><span>A RECEBER</span><span>${brl(ganho(g.e, g.ps).valor)}</span></div>` : ""}
      ${r.dinheiro ? `<div class="ln"><span>Dinheiro recebido</span><span>${brl(r.dinheiro)}</span></div>` : ""}${r.cartao ? `<div class="ln"><span>Maquininha</span><span>${brl(r.cartao)}</span></div>` : ""}
      <br><div class="c">Assinatura: ______________________</div></body></html>`);
    w.document.close(); mandarParaImpressora(w).catch(avisarImp);
  });

  $("#novoEnt").onclick = async () => {
    const r = await formulario({ titulo: "Novo entregador", campos: [
      { nome: "nome", rotulo: "Nome", placeholder: "Ex.: Carlos" },
      { nome: "telefone", rotulo: "WhatsApp", tipo: "tel", opcional: true, placeholder: "(43) 99999-9999", dica: "Usado para mandar o endereço da entrega e o resumo do dia." }],
      botao: "Cadastrar" });
    if (!r) return;
    const { error } = await sb.from("entregadores").insert({ nome: r.nome, telefone: (r.telefone || "").replace(/\D/g, "") }); if (error) return aviso(error.message, "erro");
    aviso(`${r.nome} cadastrado`, "ok");
    telaEntregadores();
  };
  C().querySelectorAll("[data-salvar]").forEach((b) => b.onclick = async () => {
    const tr = b.closest("tr"), v = (c) => tr.querySelector(`[data-c=${c}]`);
    const dec = (el) => { const x = Number(String(el.value).trim().replace(/\s|R\$/g, "").replace(",", ".") || 0); return Number.isFinite(x) && x >= 0 ? x : null; };
    const fixo = dec(v("valor_fixo")), porEnt = dec(v("valor_por_entrega"));
    if (fixo == null || porEnt == null) return aviso("Valor inválido", "erro");
    const { error } = await sb.from("entregadores").update({ nome: v("nome").value, telefone: v("telefone").value.replace(/\D/g, ""), ativo: v("ativo").checked, valor_fixo: fixo, valor_por_entrega: porEnt }).eq("id", tr.dataset.e);
    if (error) return aviso(error.message, "erro");
    aviso("Entregador salvo", "ok"); await carregarEntregadores();
  });
  C().querySelectorAll("[data-apagar]").forEach((b) => b.onclick = async () => {
    if (!(await confirmar("Remover este entregador?", "Os pedidos antigos continuam registrados.", { botao: "Remover", perigo: true }))) return;
    const { error } = await sb.from("entregadores").delete().eq("id", b.closest("tr").dataset.e); if (error) return aviso(error.message, "erro");
    aviso("Entregador removido", "ok");
    telaEntregadores();
  });
}

// ======================================================================
// Cardápio
// ======================================================================
async function telaCardapio() {
  const cd = await carregarCardapio(true);
  const { cats, prods } = cd;
  C().innerHTML = `<div class="topo-pag">${botaoMenu()}<h1>Cardápio</h1><button class="btn" id="novaCat">+ Categoria</button></div>
    <div class="caixa"><h2>Categorias</h2>
      ${cats.length ? `<table class="t"><tr><th>Nome</th><th style="width:90px">Ordem</th><th>Ativa</th><th></th></tr>${cats.map((k) => `<tr data-cat="${k.id}">
        <td><input class="campo" value="${esc(k.nome)}" data-campo="nome"></td><td><input class="campo" type="number" value="${k.ordem}" data-campo="ordem"></td>
        <td><input type="checkbox" data-campo="ativa" ${k.ativa ? "checked" : ""}></td>
        <td style="white-space:nowrap"><button class="btn sec peq" data-salvar-cat>Salvar</button> <button class="btn perigo peq" data-apagar-cat>Apagar</button></td></tr>`).join("")}</table>`
        : `<p class="vazio">Crie a primeira categoria (ex.: Salgados, Lanches, Bebidas).</p>`}
    </div>
    ${cats.map((k) => `<div class="caixa"><h2>${esc(k.nome)} <button class="btn peq" data-novo-prod="${k.id}">+ Produto</button></h2>
      ${prods.filter((x) => x.categoria_id === k.id).map((x) => `
        <div class="linha-prod ${x.ativo ? "" : "inativo"}">
          <div class="mini" style="${imgCss(x.foto_url)}"></div>
          <div><b>${esc(x.nome)}</b> ${x.destaque ? `<span class="badge alerta">⭐ destaque</span>` : ""}${x.sugerir ? ` <span class="badge">➕ peça também</span>` : ""}${x.dias_semana?.length ? ` <span class="badge-agenda">📅 ${x.dias_semana.map((d) => DIAS[d].slice(0, 3)).join(", ")}</span>` : ""}<br>
            <span class="muted">${precoEfetivo(x) < num(x.preco) ? `<b style="color:var(--ok)">${brl(precoEfetivo(x))}</b> <s>${brl(x.preco)}</s>` : num(x.preco) === 0 && precoAPartir(x, cd.grupos, cd.opcoes) > 0 ? `a partir de ${brl(precoAPartir(x, cd.grupos, cd.opcoes))} (preço pelo tamanho)` : brl(x.preco)}${x.ativo ? "" : " · oculto"}</span></div>
          <label class="check"><input type="checkbox" data-esgotar="${x.id}" ${x.esgotado ? "checked" : ""}>Esgotado</label>
          <button class="btn sec peq" data-editar="${x.id}">Editar</button><span></span>
        </div>`).join("") || `<p class="vazio">Nenhum produto.</p>`}</div>`).join("")}`;

  $("#novaCat").onclick = async () => {
    const r = await formulario({ titulo: "Nova categoria", campos: [{ nome: "nome", rotulo: "Nome da categoria", placeholder: "Ex.: Salgados, Lanches, Bebidas" }], botao: "Criar" });
    if (!r) return;
    const { error } = await sb.from("categorias").insert({ nome: r.nome, ordem: cats.length }); if (error) return aviso(error.message, "erro");
    aviso("Categoria criada", "ok");
    telaCardapio();
  };
  C().querySelectorAll("[data-salvar-cat]").forEach((b) => b.onclick = async () => {
    const row = b.closest("[data-cat]"), v = (c) => row.querySelector(`[data-campo=${c}]`);
    const { error } = await sb.from("categorias").update({ nome: v("nome").value, ordem: Number(v("ordem").value) || 0, ativa: v("ativa").checked }).eq("id", row.dataset.cat);
    if (error) return aviso(error.message, "erro");
    aviso("Categoria salva", "ok");
    telaCardapio();
  });
  C().querySelectorAll("[data-apagar-cat]").forEach((b) => b.onclick = async () => {
    const id = b.closest("[data-cat]").dataset.cat, n = prods.filter((x) => x.categoria_id === id).length;
    if (!(await confirmar("Apagar a categoria?", n ? `Os ${n} produtos dela também serão apagados.` : "", { botao: "Apagar", perigo: true }))) return;
    const { error } = await sb.from("categorias").delete().eq("id", id); if (error) return aviso(error.message, "erro");
    aviso("Categoria apagada", "ok");
    telaCardapio();
  });
  C().querySelectorAll("[data-esgotar]").forEach((cb) => cb.onchange = async () => {
    const { error } = await sb.from("produtos").update({ esgotado: cb.checked }).eq("id", cb.dataset.esgotar);
    if (error) { aviso(error.message, "erro"); cb.checked = !cb.checked; } else aviso(cb.checked ? "Marcado como esgotado" : "Disponível de novo", "ok");
  });
  C().querySelectorAll("[data-novo-prod]").forEach((b) => b.onclick = () => editarProduto(cd, null, b.dataset.novoProd));
  C().querySelectorAll("[data-editar]").forEach((b) => b.onclick = () => editarProduto(cd, b.dataset.editar));
}

async function tipoImagem(arq) {
  // arquivo salvo sem extensão (ex.: "...blob"): descobre o tipo pelos primeiros bytes
  if (/^image\//.test(arq.type)) return arq.type;
  const b = new Uint8Array(await arq.slice(0, 12).arrayBuffer());
  if (b[0] === 0x89 && b[1] === 0x50) return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
  if (b[0] === 0x47 && b[1] === 0x49) return "image/gif";
  if (b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "image/webp";
  return "image/png";
}
async function enviarFoto(arq, pasta) {
  const tipo = await tipoImagem(arq);
  const ext = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg" }[tipo] || "png";
  const caminho = `${pasta}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const up = await sb.storage.from("fotos").upload(caminho, arq, { contentType: tipo });
  if (up.error) throw up.error;
  return sb.storage.from("fotos").getPublicUrl(caminho).data.publicUrl;
}

// cardápio do dia: o produto aparece hoje?
const doDia = (p, dia = new Date().getDay()) => !p.dias_semana?.length || p.dias_semana.includes(dia);

async function editarProduto(cd, id, categoriaId) {
  const novo = !id;
  const p = novo ? { id: crypto.randomUUID(), categoria_id: categoriaId, nome: "", descricao: "", preco: "", preco_promocional: null, foto_url: null, esgotado: false, ativo: true, destaque: false, ordem: cd.prods.length }
    : { ...cd.prods.find((x) => x.id === id) };
  let gs = [];
  if (!novo) {
    const g = cd.grupos.filter((x) => x.produto_id === id);
    gs = g.map((x) => ({ ...x, opcoes: cd.opcoes.filter((y) => y.grupo_id === x.id).map((y) => ({ ...y })) }));
  }
  const m = abrirModal(`<h2>${novo ? "Novo produto" : "Editar produto"}</h2>
    <div class="grade3">
      <div style="grid-column:span 2"><label class="rot">Nome</label><input class="campo" id="pNome" maxlength="80" value="${esc(p.nome)}"></div>
      <div><label class="rot">Categoria</label><select class="campo" id="pCat">${cd.cats.map((k) => `<option value="${k.id}" ${k.id === p.categoria_id ? "selected" : ""}>${esc(k.nome)}</option>`).join("")}</select></div>
    </div>
    <label class="rot">Descrição</label><textarea class="campo" id="pDesc" rows="2" maxlength="500">${esc(p.descricao)}</textarea>
    <div class="grade3">
      <div><label class="rot">Preço (R$)</label><input class="campo" id="pPreco" type="number" min="0" step="0.01" value="${p.preco}"></div>
      <div><label class="rot">Preço promocional <span class="muted">(opcional)</span></label><input class="campo" id="pPromo" type="number" min="0" step="0.01" value="${p.preco_promocional ?? ""}"></div>
      <div><label class="rot">Ordem</label><input class="campo" id="pOrdem" type="number" value="${p.ordem}"></div>
    </div>
    <div style="display:flex;gap:1rem;align-items:center;margin-top:.7rem">
      <div class="mini" id="pPrev" style="width:64px;height:64px;border-radius:10px;background:#f4f4f5 center/cover;${imgCss(p.foto_url)}"></div>
      <div style="flex:1"><label class="rot" style="margin-top:0">Foto</label><input class="campo" id="pFoto" type="file" accept="image/*"></div>
    </div>
    <div style="display:flex;gap:1.4rem;flex-wrap:wrap;margin-top:.5rem">
      <label class="check"><input type="checkbox" id="pAtivo" ${p.ativo ? "checked" : ""}>Aparece no cardápio</label>
      <label class="check"><input type="checkbox" id="pDest" ${p.destaque ? "checked" : ""}>⭐ Destaque</label>
      <label class="check"><input type="checkbox" id="pSug" ${p.sugerir ? "checked" : ""}>➕ Sugerir na sacola ("Peça também")</label>
      <label class="check"><input type="checkbox" id="pEsg" ${p.esgotado ? "checked" : ""}>Esgotado</label>
      <label class="check" title="Não aparece no cardápio online, só no Lançar pedido"><input type="checkbox" id="pLocal" ${p.so_local ? "checked" : ""}>🍽️ Só no balcão (comer no local)</label>
    </div>
    <label class="rot">📅 Dias em que aparece <span class="muted">(cardápio do dia — nenhum marcado = todos os dias)</span></label>
    <div class="dias-prod" id="pDias">${DIAS.map((d, i) => `<label class="chip-dia"><input type="checkbox" value="${i}" ${(p.dias_semana || []).includes(i) ? "checked" : ""}>${d.slice(0, 3)}</label>`).join("")}</div>
    <h3 style="margin:1.1rem 0 .2rem">Adicionais / opções</h3>
    <p class="muted" style="margin:0;font-size:.82rem">Ex.: "Sabor" mínimo 1 máximo 1 (obrigatório escolher um); "Extras" mínimo 0 máximo 5.</p>
    <div id="grupos"></div>
    <button class="btn sec peq" id="addGrupo" style="margin-top:.6rem">+ Grupo de adicionais</button>
    <div class="erro" id="pErro"></div>
    <div style="display:flex;gap:.6rem;margin-top:.8rem">${novo ? "" : `<button class="btn perigo" id="pApagar">Apagar</button>`}<button class="btn" id="pSalvar" style="flex:1">Salvar</button></div>`, 720);

  $("#pFoto", m).onchange = (e) => { const f = e.target.files[0]; if (f) $("#pPrev", m).style.backgroundImage = `url(${URL.createObjectURL(f)})`; };
  const lerTela = () => m.querySelectorAll(".grupo-ed").forEach((ge, gi) => {
    const g = gs[gi];
    g.nome = ge.querySelector("[data-g=nome]").value; g.minimo = Number(ge.querySelector("[data-g=min]").value) || 0; g.maximo = Number(ge.querySelector("[data-g=max]").value) || 1;
    ge.querySelectorAll(".op-ed").forEach((oe, oi) => { const o = g.opcoes[oi]; o.nome = oe.querySelector("[data-o=nome]").value; o.preco = Number(oe.querySelector("[data-o=preco]").value) || 0; o.esgotado = oe.querySelector("[data-o=esg]").checked; });
  });
  const desenharGrupos = () => {
    $("#grupos", m).innerHTML = gs.map((g, gi) => `<div class="grupo-ed" data-gi="${gi}">
      <div class="grade3"><div><label class="rot">Nome do grupo</label><input class="campo" data-g="nome" value="${esc(g.nome)}"></div>
      <div><label class="rot">Mínimo</label><input class="campo" data-g="min" type="number" min="0" value="${g.minimo}"></div>
      <div><label class="rot">Máximo</label><input class="campo" data-g="max" type="number" min="1" value="${g.maximo}"></div></div>
      ${g.opcoes.map((o, oi) => `<div class="op-ed"><input class="campo" data-o="nome" placeholder="Opção" value="${esc(o.nome)}">
        <input class="campo" data-o="preco" type="number" min="0" step="0.01" placeholder="R$" value="${o.preco}">
        <label class="check"><input type="checkbox" data-o="esg" ${o.esgotado ? "checked" : ""}>Esgotado</label>
        <button class="btn perigo peq" data-rem-op="${oi}">×</button></div>`).join("")}
      <div style="display:flex;gap:.4rem;margin-top:.5rem"><button class="btn sec peq" data-add-op>+ Opção</button><button class="btn perigo peq" data-rem-grupo>Remover grupo</button></div></div>`).join("");
    m.querySelectorAll("[data-add-op]").forEach((b) => b.onclick = () => { lerTela(); gs[b.closest(".grupo-ed").dataset.gi].opcoes.push({ id: crypto.randomUUID(), nome: "", preco: 0, esgotado: false }); desenharGrupos(); });
    m.querySelectorAll("[data-rem-op]").forEach((b) => b.onclick = () => { lerTela(); gs[b.closest(".grupo-ed").dataset.gi].opcoes.splice(Number(b.dataset.remOp), 1); desenharGrupos(); });
    m.querySelectorAll("[data-rem-grupo]").forEach((b) => b.onclick = () => { lerTela(); gs.splice(Number(b.closest(".grupo-ed").dataset.gi), 1); desenharGrupos(); });
  };
  $("#addGrupo", m).onclick = () => { lerTela(); gs.push({ id: crypto.randomUUID(), nome: "", minimo: 0, maximo: 1, opcoes: [] }); desenharGrupos(); };
  desenharGrupos();

  if (!novo) $("#pApagar", m).onclick = async () => {
    if (!(await confirmar(`Apagar "${esc(p.nome)}"?`, 'Para só esconder do cardápio, desmarque "Aparece no cardápio".', { botao: "Apagar", perigo: true }))) return;
    const { error } = await sb.from("produtos").delete().eq("id", p.id); if (error) return aviso(error.message, "erro");
    aviso("Produto apagado", "ok");
    m.remove(); telaCardapio();
  };
  $("#pSalvar", m).onclick = async () => {
    lerTela();
    const erro = $("#pErro", m), btn = $("#pSalvar", m);
    erro.textContent = "";
    const nome = $("#pNome", m).value.trim(), preco = Number($("#pPreco", m).value);
    const promoTxt = $("#pPromo", m).value.trim(), promo = promoTxt === "" ? null : Number(promoTxt);
    if (!nome) return erro.textContent = "Informe o nome.";
    if (!($("#pPreco", m).value !== "" && preco >= 0)) return erro.textContent = "Informe o preço.";
    if (promo != null && !(promo >= 0 && promo < preco)) return erro.textContent = "O preço promocional precisa ser menor que o preço normal.";
    if (!cd.cats.length) return erro.textContent = "Crie uma categoria antes.";
    for (const g of gs) {
      if (!g.nome.trim()) return erro.textContent = "Dê um nome a cada grupo de adicionais.";
      if (g.minimo > g.maximo) return erro.textContent = `No grupo "${g.nome}" o mínimo é maior que o máximo.`;
      if (!g.opcoes.length) return erro.textContent = `O grupo "${g.nome}" não tem opções.`;
      if (g.opcoes.some((o) => !o.nome.trim())) return erro.textContent = `Há opção sem nome em "${g.nome}".`;
    }
    btn.disabled = true; btn.textContent = "Salvando…";
    try {
      let foto_url = p.foto_url;
      const arq = $("#pFoto", m).files[0];
      if (arq) foto_url = await enviarFoto(arq, "produtos");
      let r = await sb.from("produtos").upsert({ id: p.id, categoria_id: $("#pCat", m).value, nome, descricao: $("#pDesc", m).value.trim(), preco, preco_promocional: promo,
        foto_url, ordem: Number($("#pOrdem", m).value) || 0, ativo: $("#pAtivo", m).checked, esgotado: $("#pEsg", m).checked, destaque: $("#pDest", m).checked, sugerir: $("#pSug", m).checked, so_local: $("#pLocal", m).checked,
        dias_semana: (() => { const d = [...m.querySelectorAll("#pDias input:checked")].map((i) => Number(i.value)); return d.length && d.length < 7 ? d : null; })() });
      if (r.error) throw r.error;
      const gIds = gs.map((g) => g.id);
      let del = sb.from("grupos_adicionais").delete().eq("produto_id", p.id);
      if (gIds.length) del = del.not("id", "in", `(${gIds.join(",")})`);
      r = await del; if (r.error) throw r.error;
      if (gs.length) {
        r = await sb.from("grupos_adicionais").upsert(gs.map((g, i) => ({ id: g.id, produto_id: p.id, nome: g.nome.trim(), minimo: g.minimo, maximo: g.maximo, ordem: i }))); if (r.error) throw r.error;
        const oIds = gs.flatMap((g) => g.opcoes.map((o) => o.id));
        r = await sb.from("opcoes_adicionais").delete().in("grupo_id", gIds).not("id", "in", `(${oIds.join(",")})`); if (r.error) throw r.error;
        r = await sb.from("opcoes_adicionais").upsert(gs.flatMap((g) => g.opcoes.map((o, i) => ({ id: o.id, grupo_id: g.id, nome: o.nome.trim(), preco: o.preco, esgotado: o.esgotado, ordem: i })))); if (r.error) throw r.error;
      }
      m.remove(); telaCardapio(); aviso("Produto salvo", "ok");
    } catch (e) { erro.textContent = "Erro ao salvar: " + (e.message || e); btn.disabled = false; btn.textContent = "Salvar"; }
  };
}

// ======================================================================
// Cupons
// ======================================================================
const NOME_TIPO_CUPOM = { percentual: "% de desconto", valor: "R$ de desconto", frete: "Frete grátis" };
async function telaCupons() {
  const { data: cupons } = await sb.from("cupons").select("*").order("criado_em", { ascending: false });
  const desc = (c) => c.tipo === "percentual" ? `${num(c.valor)}% off` : c.tipo === "valor" ? `${brl(c.valor)} off` : "Frete grátis";
  C().innerHTML = `<div class="topo-pag">${botaoMenu()}<h1>Cupons</h1><button class="btn" id="novoCupom">+ Cupom</button></div>
    <div class="caixa"><table class="t"><tr><th>Código</th><th>Desconto</th><th>Pedido mínimo</th><th>Regras</th><th class="num">Usos</th><th>Ativo</th><th></th></tr>
    ${(cupons || []).map((c) => `<tr><td><b style="font-family:monospace;font-size:.95rem">${esc(c.codigo)}</b></td><td>${desc(c)}</td><td>${num(c.pedido_minimo) ? brl(c.pedido_minimo) : "—"}</td>
      <td>${[c.primeira_compra && `<span class="badge azul">1ª compra</span>`, c.validade && `<span class="badge ${new Date(c.validade + "T23:59") < new Date() ? "perigo" : ""}">até ${dataBR(c.validade + "T12:00")}</span>`].filter(Boolean).join(" ") || "—"}</td>
      <td class="num">${c.usos}${c.limite_usos ? " / " + c.limite_usos : ""}</td>
      <td><input type="checkbox" data-ativo="${c.id}" ${c.ativo ? "checked" : ""}></td>
      <td style="white-space:nowrap"><button class="btn sec peq" data-ed="${c.id}">Editar</button> <button class="btn perigo peq" data-del="${c.id}">×</button></td></tr>`).join("") || `<tr><td colspan="7" class="vazio">Nenhum cupom ainda. Ideias: BEMVINDO10 (10% na 1ª compra), FRETEGRATIS (acima de R$ 50).</td></tr>`}
    </table></div>`;
  $("#novoCupom").onclick = () => editarCupom(null);
  C().querySelectorAll("[data-ed]").forEach((b) => b.onclick = () => editarCupom(cupons.find((c) => c.id === b.dataset.ed)));
  C().querySelectorAll("[data-ativo]").forEach((cb) => cb.onchange = async () => { const { error } = await sb.from("cupons").update({ ativo: cb.checked }).eq("id", cb.dataset.ativo); if (error) aviso(error.message, "erro"); else aviso(cb.checked ? "Cupom ativado" : "Cupom desativado", "ok"); });
  C().querySelectorAll("[data-del]").forEach((b) => b.onclick = async () => { if (!(await confirmar("Apagar este cupom?", "", { botao: "Apagar", perigo: true }))) return; const { error } = await sb.from("cupons").delete().eq("id", b.dataset.del); if (error) return aviso(error.message, "erro"); aviso("Cupom apagado", "ok"); telaCupons(); });
}
function editarCupom(c) {
  const novo = !c;
  c = c || { codigo: "", tipo: "percentual", valor: 10, pedido_minimo: 0, primeira_compra: false, validade: "", limite_usos: "", ativo: true };
  const m = abrirModal(`<h2>${novo ? "Novo cupom" : "Editar cupom"}</h2>
    <div class="grade2"><div><label class="rot">Código</label><input class="campo" id="kCod" style="text-transform:uppercase" maxlength="30" value="${esc(c.codigo)}" placeholder="BEMVINDO10"></div>
      <div><label class="rot">Tipo</label><select class="campo" id="kTipo">${Object.entries(NOME_TIPO_CUPOM).map(([k, t]) => `<option value="${k}" ${c.tipo === k ? "selected" : ""}>${t}</option>`).join("")}</select></div></div>
    <div class="grade2"><div id="kValorBox"><label class="rot" id="kValorRot">Valor</label><input class="campo" id="kValor" type="number" min="0" step="0.01" value="${c.valor}"></div>
      <div><label class="rot">Pedido mínimo (R$)</label><input class="campo" id="kMin" type="number" min="0" step="0.01" value="${c.pedido_minimo}"></div></div>
    <div class="grade2"><div><label class="rot">Válido até <span class="muted">(opcional)</span></label><input class="campo" id="kVal" type="date" value="${c.validade || ""}"></div>
      <div><label class="rot">Limite de usos <span class="muted">(opcional)</span></label><input class="campo" id="kLim" type="number" min="1" value="${c.limite_usos ?? ""}"></div></div>
    <label class="check" style="margin-top:.8rem"><input type="checkbox" id="kPrim" ${c.primeira_compra ? "checked" : ""}>Só na primeira compra do cliente</label>
    <label class="check"><input type="checkbox" id="kAtivo" ${c.ativo ? "checked" : ""}>Ativo</label>
    <div class="erro" id="kErro"></div><button class="btn bloco" id="kSalvar">Salvar</button>`, 520);
  const ajustar = () => { const t = $("#kTipo", m).value; $("#kValorBox", m).classList.toggle("oculto", t === "frete"); $("#kValorRot", m).textContent = t === "percentual" ? "Porcentagem (%)" : "Valor (R$)"; };
  $("#kTipo", m).onchange = ajustar; ajustar();
  $("#kSalvar", m).onclick = async () => {
    const codigo = $("#kCod", m).value.trim().toUpperCase().replace(/\s+/g, "");
    const tipo = $("#kTipo", m).value, valor = tipo === "frete" ? 0 : Number($("#kValor", m).value);
    if (!codigo) return $("#kErro", m).textContent = "Informe o código.";
    if (tipo !== "frete" && !(valor > 0)) return $("#kErro", m).textContent = "Informe o valor do desconto.";
    if (tipo === "percentual" && valor > 100) return $("#kErro", m).textContent = "A porcentagem vai até 100.";
    const dados = { codigo, tipo, valor, pedido_minimo: Number($("#kMin", m).value) || 0, validade: $("#kVal", m).value || null,
      limite_usos: $("#kLim", m).value ? Number($("#kLim", m).value) : null, primeira_compra: $("#kPrim", m).checked, ativo: $("#kAtivo", m).checked };
    const r = novo ? await sb.from("cupons").insert(dados) : await sb.from("cupons").update(dados).eq("id", c.id);
    if (r.error) return $("#kErro", m).textContent = r.error.code === "23505" ? "Já existe um cupom com esse código." : r.error.message;
    m.remove(); telaCupons(); aviso("Cupom salvo", "ok");
  };
}

// ======================================================================
// Entrega e horários
// ======================================================================
async function telaEntrega() {
  const [{ data: bairrosDb }, { data: horarios }] = await Promise.all([sb.from("bairros").select("*").order("nome"), sb.from("horarios").select("*")]);
  let bairros = bairrosDb || [];
  const faixas = DIAS.map((_, i) => (horarios || []).filter((h) => h.dia_semana === i).map((h) => ({ abre: h.abre.slice(0, 5), fecha: h.fecha.slice(0, 5) })).sort((a, b) => a.abre.localeCompare(b.abre)));
  const desenharHorarios = () => DIAS.map((d, i) => `<tr><td style="width:110px"><b>${d}</b></td><td>
    ${faixas[i].map((f, k) => `<div class="faixa"><input class="campo" type="time" data-d="${i}" data-k="${k}" data-c="abre" value="${f.abre}"> às
      <input class="campo" type="time" data-d="${i}" data-k="${k}" data-c="fecha" value="${f.fecha}"><button class="btn perigo peq" data-rem-f="${i}-${k}">×</button></div>`).join("") || `<span class="muted">Fechado</span>`}
    </td><td style="width:1%;white-space:nowrap"><button class="btn sec peq" data-add-f="${i}">+ horário</button>${i > 0 ? ` <button class="btn sec peq" data-copiar="${i}" title="Copiar do dia anterior">⧉ igual ${DIAS[i - 1].slice(0, 3).toLowerCase()}</button>` : ""}</td></tr>`).join("");
  let fx = [...(loja.faixas_km || [])].sort((a, b) => a.ate - b.ate);
  let modo = loja.modo_taxa || "bairro";
  let buscaB = "", soSemKm = false;
  const lojaTmp = () => ({ ...loja, modo_taxa: modo, faixas_km: fx });
  const desenharFaixas = () => fx.map((f, k) => `<tr><td>até <input class="campo curto" data-fx="${k}" data-c="ate" inputmode="decimal" value="${String(f.ate).replace(".", ",")}"> km</td>
    <td>R$ <input class="campo curto" data-fx="${k}" data-c="taxa" inputmode="decimal" value="${num(f.taxa).toFixed(2).replace(".", ",")}"></td>
    <td><button class="btn perigo peq" data-rem-fx="${k}">×</button></td></tr>`).join("") + `<tr><td colspan="3" class="muted" style="font-size:.85rem">Acima de ${fx.length ? String(fx[fx.length - 1].ate).replace(".", ",") : "0"} km: <b>não entrega</b></td></tr>`;
  const desenharBairros = () => {
    const t = buscaB.trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    const lista = [...bairros].sort((a, b) => (b.ativo - a.ativo) || a.nome.localeCompare(b.nome)).filter((b) => (!t || b.nome.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").includes(t)) && (!soSemKm || b.distancia_km == null));
    return lista.map((b) => { const cobra = taxaDoBairro(lojaTmp(), b);
      return `<tr data-b="${b.id}" class="${b.ativo ? "" : "inativo"}"><td><input class="campo" data-c="nome" value="${esc(b.nome)}"></td>
      <td><input class="campo curto" data-c="distancia_km" inputmode="decimal" placeholder="?" value="${b.distancia_km == null ? "" : String(b.distancia_km).replace(".", ",")}"></td>
      <td><input class="campo curto" data-c="taxa" inputmode="decimal" placeholder="faixa" value="${b.taxa == null ? "" : num(b.taxa).toFixed(2).replace(".", ",")}"></td>
      <td><b>${cobra == null ? `<span class="badge perigo">fora da área</span>` : brl(cobra)}</b></td>
      <td><input type="checkbox" data-c="ativo" ${b.ativo ? "checked" : ""}></td><td><button class="btn perigo peq" data-del-b>×</button></td></tr>`; }).join("")
      || `<tr><td colspan="6" class="vazio">${bairros.length ? "Nenhum bairro na busca" : "Nenhum bairro — usando taxa fixa."}</td></tr>`;
  };
  const semKm = () => bairros.filter((b) => b.ativo && b.distancia_km == null).length;
  C().innerHTML = `<div class="topo-pag">${botaoMenu()}<h1>Entrega e horários</h1></div>
    <div class="caixa"><h2>Como cobrar a entrega</h2>
      <div class="seg" style="max-width:620px">${[["bairro", "📍 Por bairro"], ["raio", "📏 Por km do bairro"], ["mapa", "🗺️ Raio no mapa (aiqfome)"]].map(([v, t]) => `<button data-modo="${v}" class="${modo === v ? "ativo" : ""}">${t}</button>`).join("")}</div>
      <p class="muted" id="explicaModo" style="margin:.6rem 0"></p>
      <div class="grade2">
        <div><label class="rot">Endereço da loja (ponto de partida)</label><input class="campo" id="eOrigem" value="${esc(loja.endereco_origem || "")}">
          <label class="rot">Coordenadas da loja <span class="muted">(preenche sozinho; pode colar do Google Maps)</span></label>
          <input class="campo" id="eCoord" placeholder="-23.55, -51.46" value="${loja.lat != null ? loja.lat.toFixed(6) + ", " + loja.lng.toFixed(6) : ""}"></div>
        <div><label class="rot">Faixas de distância</label><table class="t" id="tabFx">${desenharFaixas()}</table>
          <button class="btn sec peq" id="addFx" style="margin-top:.4rem">+ faixa</button></div>
      </div>
      <div class="erro" id="eErro"></div><button class="btn" id="eSalvar">Salvar forma de cobrança</button>
    </div>
    <div class="caixa"><h2><span>🗺️ Mapa de entrega</span> <span class="muted" style="font-size:.85rem;font-weight:400" id="mInfo">Clique no mapa para simular um endereço</span></h2>
      <div id="mapaEnt" style="height:440px;border-radius:12px;border:1px solid var(--linha);background:#eef"></div>
      <p class="muted" style="margin:.5rem 0 0;font-size:.85rem">Os círculos são as faixas de km medidas em <b>linha reta</b> a partir da loja 🏪. Arraste a loja para ajustar o ponto de partida (depois clique em Salvar forma de cobrança). Bolinhas = bairros, na cor da faixa em que caem.</p>
    </div>
    <div class="caixa"><h2><span>Bairros (<span id="nB">${bairros.length}</span>)</span> <span style="display:flex;gap:.4rem;flex-wrap:wrap">
        <button class="btn sec peq" id="calcKm">📏 Calcular distâncias</button><button class="btn peq" id="addBairro">+ Bairro</button></span></h2>
      <p class="muted" style="margin-top:0">O cliente escolhe o bairro na sacola. <b>Taxa vazia</b> = usa a faixa de km. Desmarque "ativo" para bairros que você não atende. As mudanças salvam sozinhas.</p>
      <div id="progKm" class="oculto aviso-som" style="margin-bottom:.6rem"></div>
      <div style="display:flex;gap:.6rem;align-items:center;flex-wrap:wrap;margin-bottom:.5rem">
        <input class="campo" id="bBusca" placeholder="🔎 Buscar bairro" style="max-width:280px">
        <label class="check" style="margin:0"><input type="checkbox" id="bSemKm"> só os sem km (<span id="nSemKm">${semKm()}</span>)</label></div>
      <div class="rolagem"><table class="t" id="tabB"><tr><th>Bairro</th><th style="width:90px">km</th><th style="width:110px">Taxa própria</th><th>Cobra</th><th>Ativo</th><th></th></tr><tbody id="corpoB">${desenharBairros()}</tbody></table></div>
    </div>
    <div class="caixa"><h2>Horário de funcionamento</h2>
      <label class="check"><input type="checkbox" id="hAuto" ${loja.horario_automatico ? "checked" : ""}><b>Abrir e fechar a loja automaticamente nestes horários</b></label>
      <p class="muted" style="margin:.2rem 0 .6rem">O botão "Loja aberta/fechada" do menu continua funcionando para pausar a loja quando precisar. Para horário que passa da meia-noite, use por exemplo 18:00 às 02:00.</p>
      <table class="t" id="tabHor">${desenharHorarios()}</table>
      <div class="erro" id="hErro"></div><button class="btn" id="hSalvar">Salvar horários</button>
    </div>`;
  const lerFaixas = () => C().querySelectorAll("#tabHor input[type=time]").forEach((i) => faixas[i.dataset.d][i.dataset.k][i.dataset.c] = i.value);
  const ligarHorarios = () => {
    C().querySelectorAll("[data-add-f]").forEach((b) => b.onclick = () => { lerFaixas(); faixas[b.dataset.addF].push({ abre: "18:00", fecha: "23:00" }); $("#tabHor").innerHTML = desenharHorarios(); ligarHorarios(); });
    C().querySelectorAll("[data-rem-f]").forEach((b) => b.onclick = () => { lerFaixas(); const [d, k] = b.dataset.remF.split("-"); faixas[d].splice(k, 1); $("#tabHor").innerHTML = desenharHorarios(); ligarHorarios(); });
    C().querySelectorAll("[data-copiar]").forEach((b) => b.onclick = () => { lerFaixas(); const i = Number(b.dataset.copiar); faixas[i] = faixas[i - 1].map((f) => ({ ...f })); $("#tabHor").innerHTML = desenharHorarios(); ligarHorarios(); });
  };
  ligarHorarios();
  $("#hSalvar").onclick = async () => {
    lerFaixas();
    const linhas = faixas.flatMap((fs, d) => fs.map((f) => ({ dia_semana: d, abre: f.abre, fecha: f.fecha })));
    if (linhas.some((l) => !l.abre || !l.fecha || l.abre === l.fecha)) return $("#hErro").textContent = "Confira os horários (abertura e fechamento iguais ou vazios).";
    const auto = $("#hAuto").checked;
    if (auto && !linhas.length) return $("#hErro").textContent = "Cadastre ao menos um horário para usar o modo automático.";
    let r = await sb.from("horarios").delete().not("id", "is", null); if (r.error) return $("#hErro").textContent = r.error.message;
    if (linhas.length) { r = await sb.from("horarios").insert(linhas); if (r.error) return $("#hErro").textContent = r.error.message; }
    r = await sb.from("loja").update({ horario_automatico: auto }).eq("id", 1); if (r.error) return $("#hErro").textContent = r.error.message;
    await carregarLoja();
    $("#hErro").textContent = ""; $("#hSalvar").textContent = "Salvo ✓"; setTimeout(() => $("#hSalvar") && ($("#hSalvar").textContent = "Salvar horários"), 1500);
  };

  const explicar = () => $("#explicaModo").innerHTML = modo === "mapa"
    ? "Igual ao aiqfome: na sacola o cliente <b>marca a casa no mapa</b> e a taxa sai da distância em <b>linha reta</b> até a loja, pelas faixas abaixo (os círculos do mapa). Fora do último círculo, não entrega."
    : modo === "raio"
    ? "A taxa sai da <b>distância de carro</b> entre a loja e o bairro, pelas faixas abaixo. A taxa própria do bairro é ignorada."
    : "Cada bairro usa a <b>taxa própria</b>. Bairro com taxa vazia usa a faixa de km. Sem km nem taxa, vale a taxa fixa da aba Loja.";
  const lerFx = () => C().querySelectorAll("[data-fx]").forEach((i) => fx[i.dataset.fx][i.dataset.c] = Number(i.value.replace(",", ".")) || 0);
  const ligarFx = () => {
    C().querySelectorAll("[data-rem-fx]").forEach((b) => b.onclick = () => { lerFx(); fx.splice(b.dataset.remFx, 1); $("#tabFx").innerHTML = desenharFaixas(); ligarFx(); redesenharB(); });
    C().querySelectorAll("[data-fx]").forEach((i) => i.onchange = () => { lerFx(); redesenharB(); });
  };
  const redesenharB = () => { $("#corpoB").innerHTML = desenharBairros(); $("#nSemKm").textContent = semKm(); $("#nB").textContent = bairros.length; ligarB(); redesenharMapa(); };
  // ---- mapa com os raios ----
  let L = null, mapa = null, camadas = [], pinoLoja = null, pinoTeste = null;
  const pontoLoja = () => lerCoord() || (loja.lat != null ? { lat: loja.lat, lng: loja.lng } : null);
  function redesenharMapa() {
    if (!mapa) return;
    camadas.forEach((c) => c.remove()); camadas = [];
    const o = pontoLoja(); if (!o) return;
    camadas = desenharRaios(L, mapa, o, fx).filter((c) => { if (c.options.icon?.options.className === "pino-loja") { c.remove(); return false; } return true; });
    if (!pinoLoja) {
      pinoLoja = L.marker([o.lat, o.lng], { draggable: true, icon: L.divIcon({ className: "pino-loja", html: "🏪", iconSize: [30, 30], iconAnchor: [15, 15] }) }).addTo(mapa);
      pinoLoja.on("dragend", () => { const p = pinoLoja.getLatLng(); $("#eCoord").value = p.lat.toFixed(6) + ", " + p.lng.toFixed(6); redesenharMapa(); $("#mInfo").textContent = "Loja movida — clique em Salvar forma de cobrança"; });
    }
    const ord = [...fx].filter((f) => f.ate > 0).sort((a, b) => a.ate - b.ate);
    for (const b of bairros.filter((b) => b.ativo && b.lat != null)) {
      const km = kmLinhaReta(o.lat, o.lng, b.lat, b.lng), k = ord.findIndex((f) => km <= f.ate);
      const cor = k < 0 ? "#64748b" : CORES_FAIXA[k % CORES_FAIXA.length];
      camadas.push(L.circleMarker([b.lat, b.lng], { radius: 5, color: "#fff", weight: 1, fillColor: cor, fillOpacity: 1 })
        .bindTooltip(`${esc(b.nome)} · ${kmBonito(km)} em linha reta${b.distancia_km != null ? ` · ${kmBonito(b.distancia_km)} de carro` : ""}`).addTo(mapa));
    }
  }
  (async () => {
    try {
      L = await carregarLeaflet();
      if (!$("#mapaEnt")) return;
      if (!document.getElementById("cssMapa")) { const st = document.createElement("style"); st.id = "cssMapa"; st.textContent = CSS_MAPA; document.head.appendChild(st); }
      const o = pontoLoja() || { lat: -23.55, lng: -51.46 };
      const maior = Math.max(2, ...fx.map((f) => Number(f.ate) || 0));
      mapa = L.map("mapaEnt", { scrollWheelZoom: false }).setView([o.lat, o.lng], 13);
      L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(mapa);
      mapa.fitBounds(L.latLng(o.lat, o.lng).toBounds(maior * 2000));
      mapa.on("click", (e) => {
        const p = pontoLoja(); if (!p) return;
        const km = kmLinhaReta(p.lat, p.lng, e.latlng.lat, e.latlng.lng), t = taxaPorFaixa(km, fx);
        pinoTeste?.remove();
        pinoTeste = L.marker(e.latlng, { icon: L.divIcon({ className: "pino-cliente", html: "📍", iconSize: [30, 30], iconAnchor: [15, 28] }) }).addTo(mapa);
        $("#mInfo").innerHTML = `Ponto clicado: <b>${kmBonito(km)}</b> em linha reta · ${t == null ? '<b style="color:#dc2626">fora da área</b>' : `taxa <b>${t ? brl(t) : "grátis"}</b>`}`;
      });
      redesenharMapa();
    } catch (e) { if ($("#mapaEnt")) $("#mapaEnt").innerHTML = `<p class="vazio">${esc(e.message)}</p>`; }
  })();
  explicar(); ligarFx();
  C().querySelectorAll("[data-modo]").forEach((b) => b.onclick = () => { modo = b.dataset.modo; C().querySelectorAll("[data-modo]").forEach((x) => x.classList.toggle("ativo", x === b)); explicar(); redesenharB(); });
  $("#addFx").onclick = () => { lerFx(); const ult = fx[fx.length - 1]; fx.push({ ate: ult ? ult.ate + 2 : 2, taxa: ult ? ult.taxa + 2 : 5 }); $("#tabFx").innerHTML = desenharFaixas(); ligarFx(); };
  const lerCoord = () => { const m = $("#eCoord").value.match(/(-?\d+(?:\.\d+)?)\s*[,; ]\s*(-?\d+(?:\.\d+)?)/); return m ? { lat: Number(m[1]), lng: Number(m[2]) } : null; };
  $("#eSalvar").onclick = async () => {
    lerFx();
    const faixas = fx.filter((f) => f.ate > 0).sort((a, b) => a.ate - b.ate);
    if (modo !== "bairro" && !faixas.length) return $("#eErro").textContent = "Cadastre ao menos uma faixa de km.";
    const c = lerCoord();
    if (modo === "mapa" && !c && loja.lat == null) return $("#eErro").textContent = "Informe as coordenadas da loja (ou arraste a 🏪 no mapa).";
    const { error } = await sb.from("loja").update({ modo_taxa: modo, faixas_km: faixas, endereco_origem: $("#eOrigem").value.trim(), ...(c ? c : {}) }).eq("id", 1);
    if (error) return $("#eErro").textContent = error.message;
    $("#eErro").textContent = ""; await carregarLoja(); fx = [...loja.faixas_km]; $("#tabFx").innerHTML = desenharFaixas(); ligarFx();
    aviso("Forma de cobrança salva", "ok");
  };
  $("#bBusca").oninput = (e) => { buscaB = e.target.value; redesenharB(); };
  $("#bSemKm").onchange = (e) => { soSemKm = e.target.checked; redesenharB(); };
  function ligarB() {
    C().querySelectorAll("#corpoB [data-c]").forEach((inp) => inp.onchange = async () => {
      const tr = inp.closest("tr"), b = bairros.find((x) => x.id === tr.dataset.b), c = inp.dataset.c;
      let v = inp.type === "checkbox" ? inp.checked : inp.value.trim();
      if (c === "taxa" || c === "distancia_km") v = v === "" ? null : Number(String(v).replace(",", "."));
      if ((c === "taxa" || c === "distancia_km") && v != null && !(v >= 0)) return aviso("Número inválido", "erro");
      if (c === "nome" && !v) return aviso("O nome não pode ficar vazio", "erro");
      const { error } = await sb.from("bairros").update({ [c]: v }).eq("id", b.id);
      if (error) return aviso(error.message, "erro");
      b[c] = v; aviso(`${b.nome} salvo`, "ok");
      if (c !== "nome") redesenharB();
    });
    C().querySelectorAll("#corpoB [data-del-b]").forEach((bt) => bt.onclick = async () => {
      const b = bairros.find((x) => x.id === bt.closest("tr").dataset.b);
      if (!(await confirmar(`Remover ${b.nome}?`, "Se quiser só parar de atender, é melhor desmarcar \"ativo\".", { botao: "Remover", perigo: true }))) return;
      const { error } = await sb.from("bairros").delete().eq("id", b.id); if (error) return aviso(error.message, "erro");
      bairros = bairros.filter((x) => x !== b); redesenharB(); aviso("Bairro removido", "ok");
    });
  }
  ligarB();
  $("#addBairro").onclick = async () => {
    const r = await formulario({ titulo: "Novo bairro", campos: [
      { nome: "nome", rotulo: "Nome do bairro", placeholder: "Ex.: Jardim Novo" },
      { nome: "distancia_km", rotulo: "Distância da loja (km)", tipo: "number", opcional: true, dica: "Deixe vazio e use \"Calcular distâncias\"." },
      { nome: "taxa", rotulo: "Taxa própria", tipo: "number", prefixo: "R$", opcional: true, dica: "Vazio = usa a faixa de km." }], botao: "Adicionar" });
    if (!r) return;
    const { data, error } = await sb.from("bairros").insert({ nome: r.nome, taxa: r.taxa, distancia_km: r.distancia_km }).select().single();
    if (error) return aviso(error.code === "23505" ? "Esse bairro já existe." : error.message, "erro");
    bairros.push(data); bairros.sort((a, b) => a.nome.localeCompare(b.nome)); redesenharB(); aviso(`${r.nome} adicionado`, "ok");
  };
  $("#calcKm").onclick = async () => {
    const todos = semKm() === 0;
    const alvo = bairros.filter((b) => b.ativo && (todos || b.distancia_km == null));
    if (!alvo.length) return aviso("Nenhum bairro ativo para calcular.", "erro");
    if (!(await confirmar("Calcular distâncias?", `Vou localizar ${alvo.length} bairro(s) no mapa (OpenStreetMap) e medir a distância de carro até a loja. Leva uns ${Math.ceil(alvo.length * 1.2 / 60)} min — deixe esta tela aberta.${todos ? " Todos já têm km: vou recalcular." : ""}`, { botao: "Calcular" }))) return;
    const prog = $("#progKm"); prog.classList.remove("oculto");
    const msg = (t) => prog.innerHTML = `<span>${t}</span>`;
    try {
      let origem = lerCoord();
      if (!origem) {
        msg("Localizando a loja…");
        origem = await localizarEndereco($("#eOrigem").value);
        if (!origem) { msg("❌ Não achei o endereço da loja no mapa. Cole as coordenadas (Google Maps → clique no local → copie os números) e tente de novo."); return; }
        $("#eCoord").value = origem.lat.toFixed(6) + ", " + origem.lng.toFixed(6);
        await sb.from("loja").update({ lat: origem.lat, lng: origem.lng, endereco_origem: $("#eOrigem").value.trim() }).eq("id", 1);
      }
      const cidade = cidadeDe($("#eOrigem").value);
      let feitos = 0, achados = 0;
      const pontos = [];
      for (const b of alvo) {
        msg(`Localizando bairros… ${++feitos}/${alvo.length} <b>${esc(b.nome)}</b>`);
        const pt = await localizarBairro(b.nome, cidade, origem);
        if (pt) { pontos.push({ b, ...pt }); achados++; }
        await esperar(1100); // regra de uso do OpenStreetMap: 1 consulta por segundo
      }
      msg(`Medindo distâncias de carro… (${achados} bairros achados)`);
      const kms = await distanciasCarro(origem, pontos);
      let salvos = 0;
      for (let k = 0; k < pontos.length; k++) {
        const { b, lat, lng } = pontos[k], km = kms[k];
        if (km == null) continue;
        const { error } = await sb.from("bairros").update({ lat, lng, distancia_km: km }).eq("id", b.id);
        if (!error) { b.lat = lat; b.lng = lng; b.distancia_km = km; salvos++; }
      }
      redesenharB();
      const falt = alvo.length - salvos;
      msg(`✅ Pronto: ${salvos} bairro(s) com distância.${falt ? ` ${falt} não foram achados no mapa — marque "só os sem km" e digite o km deles (ou desative).` : ""}`);
    } catch (e) { msg("❌ Erro: " + esc(e.message || String(e)) + ". Tente de novo em alguns minutos."); }
  };
}

// ----- mapa (OpenStreetMap) — roda no navegador de quem usa o painel -----
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const cidadeDe = (end) => (String(end).match(/,\s*([^,\-]+?)\s*(?:-\s*[A-Za-z]{2})?\s*$/) || [])[1]?.trim() || "";
function kmReta(a, b) {
  const R = 6371, r = (x) => x * Math.PI / 180, dLat = r(b.lat - a.lat), dLng = r(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const MAPA = { busca: "https://nominatim.openstreetmap.org/search", rotas: "https://router.project-osrm.org" };
async function nominatim(params) {
  const u = MAPA.busca + "?" + new URLSearchParams({ format: "json", limit: "5", countrycodes: "br", ...params });
  const r = await buscarNet(u, { headers: { "Accept-Language": "pt-BR" } });
  if (!r.ok) throw new Error("mapa indisponível (" + r.status + ")");
  return (await r.json()).map((x) => ({ lat: Number(x.lat), lng: Number(x.lon), nome: x.display_name }));
}
async function localizarEndereco(end) {
  let res = await nominatim({ q: end });
  if (!res.length) { await esperar(1100); res = await nominatim({ q: end.replace(/,?\s*\d+\s*(?=,)/, "") }); } // sem o número
  return res[0] || null;
}
async function localizarBairro(nome, cidade, origem) {
  const simples = nome.replace(/^(Loteamento Residencial|Loteamento|Núcleo Habitacional|Conjunto Habitacional|Parque Residencial|Vila Residencial|Jardim Residencial|Residencial|Residêncial)\s+/i, "");
  const tentativas = [...new Set([nome, simples])];
  for (const [k, t] of tentativas.entries()) {
    if (k) await esperar(1100);
    const res = await nominatim({ q: `${t}, ${cidade}, Paraná` });
    const perto = res.find((x) => kmReta(origem, x) < 25); // descarta homônimos de outras cidades
    if (perto) return { lat: perto.lat, lng: perto.lng };
  }
  return null;
}
async function distanciasCarro(origem, pontos) {
  const out = [];
  for (let i = 0; i < pontos.length; i += 80) {
    const lote = pontos.slice(i, i + 80);
    const coords = [origem, ...lote].map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(";");
    let kms = null;
    try {
      const r = await buscarNet(`${MAPA.rotas}/table/v1/driving/${coords}?sources=0&annotations=distance`);
      const j = await r.json();
      if (j.code === "Ok") kms = j.distances[0].slice(1).map((m) => m == null ? null : Math.round(m / 100) / 10);
    } catch {}
    // sem a rota de carro, usa a linha reta + 30% (aproximação)
    out.push(...lote.map((p, k) => kms?.[k] ?? Math.round(kmReta(origem, p) * 13) / 10));
    await esperar(500);
  }
  return out;
}

// ======================================================================
// Avaliações
// ======================================================================
async function telaAvaliacoes() {
  C().innerHTML = `<div class="topo-pag">${botaoMenu()}<h1>Avaliações</h1></div><div id="avCorpo"><p class="muted">Carregando…</p></div>`;
  const { data, error } = await sb.from("avaliacoes").select("*").order("criado_em", { ascending: false }).limit(500);
  if (error) return $("#avCorpo").innerHTML = `<p class="erro">${esc(error.message)}</p>`;
  const av = data || [];
  const ids = av.map((a) => a.pedido_id);
  const { data: ps } = ids.length ? await sb.from("pedidos").select("id,numero,cliente_nome,cliente_telefone").in("id", ids) : { data: [] };
  const porId = new Map((ps || []).map((p) => [p.id, p]));
  av.forEach((a) => a.pedidos = porId.get(a.pedido_id));
  const media = av.length ? av.reduce((s, a) => s + a.nota, 0) / av.length : 0;
  const est = (n) => `<span style="color:#f5a524;letter-spacing:.05rem">${"★".repeat(n)}${"☆".repeat(5 - n)}</span>`;
  $("#avCorpo").innerHTML = `<div class="kpis">
      <div class="kpi"><span>Nota média</span><b>${av.length ? media.toFixed(1).replace(".", ",") : "—"} ${av.length ? est(Math.round(media)) : ""}</b><small>${av.length} avaliações</small></div>
      ${[5, 4, 3, 2, 1].map((n) => `<div class="kpi"><span>${est(n)}</span><b>${av.filter((a) => a.nota === n).length}</b></div>`).join("")}</div>
    <div class="caixa">${av.length ? `<table class="t"><tr><th>Data</th><th>Pedido</th><th>Cliente</th><th>Nota</th><th>Comentário</th><th></th></tr>${av.map((a) => `<tr>
      <td>${dataBR(a.criado_em)}</td><td>#${a.pedidos?.numero ?? "—"}</td><td>${esc(a.pedidos?.cliente_nome || "")}</td><td style="white-space:nowrap">${est(a.nota)}</td>
      <td>${a.comentario ? esc(a.comentario) : `<span class="muted">—</span>`}</td>
      <td style="white-space:nowrap">${foneAv(a) ? `<a class="btn sec peq" target="_blank" title="WhatsApp ${esc(foneBonito(foneAv(a)))}" href="https://wa.me/${foneWhats(foneAv(a))}?text=${encodeURIComponent(`Olá, ${(a.pedidos?.cliente_nome || "").split(" ")[0]}! Obrigado pela avaliação do pedido #${a.pedidos?.numero ?? ""} 😊`)}">💬</a>` : ""}</td></tr>`).join("")}</table>`
      : `<p class="vazio">Nenhuma avaliação ainda. Depois que o pedido é marcado como entregue, o cliente vê as estrelinhas na página do pedido.</p>`}</div>`;
  // número que recebe as avaliações no WhatsApp
  const { data: cfgAv } = await sb.from("config_privada").select("whatsapp_avaliacoes").eq("id", 1).maybeSingle();
  $("#avCorpo").insertAdjacentHTML("afterbegin", `<div class="caixa"><h2>📲 Receber as avaliações no WhatsApp</h2>
    <p class="muted" style="margin-top:0">Toda avaliação nova chega neste número, com as estrelas, o comentário e o número do pedido. Notas de 1 a 3 chegam com um alerta para você chamar o cliente.</p>
    <div style="display:flex;gap:.5rem;align-items:end;flex-wrap:wrap">
      <div><label class="rot">WhatsApp que recebe (com DDD)</label><input class="campo" id="avNum" type="tel" inputmode="tel" placeholder="(43) 99999-9999" value="${esc(cfgAv?.whatsapp_avaliacoes ? foneBonito(cfgAv.whatsapp_avaliacoes) : "")}"></div>
      <button class="btn" id="avSalvarNum">Salvar</button><button class="btn sec" id="avTesteNum" ${cfgAv?.whatsapp_avaliacoes ? "" : "disabled"}>📲 Enviar teste</button></div>
    <p class="muted" style="margin-bottom:0;font-size:.85rem">Usa o mesmo WhatsApp conectado em <b>WhatsApp automático</b>. Deixe vazio para não receber.</p></div>`);
  $("#avSalvarNum").onclick = async () => {
    const dig = $("#avNum").value.replace(/\D/g, "").replace(/^55(?=\d{10,11}$)/, "");
    if (dig && (dig.length < 10 || dig.length > 11)) return aviso("Número incompleto: use DDD + número.", "erro");
    const { error } = await sb.from("config_privada").update({ whatsapp_avaliacoes: dig || null }).eq("id", 1);
    if (error) return aviso("Não salvou: " + error.message, "erro");
    aviso(dig ? "Pronto! As avaliações vão chegar nesse número." : "Não vai mais receber avaliações no WhatsApp.", "ok"); telaAvaliacoes();
  };
  $("#avTesteNum").onclick = async () => {
    const b = $("#avTesteNum"); b.disabled = true; b.textContent = "Enviando…";
    try { await chamarWhats({ teste_avaliacao: true }); aviso("Teste enviado! Confira o WhatsApp.", "ok"); }
    catch (e) { aviso("Não enviou: " + e.message, "erro"); }
    b.disabled = false; b.textContent = "📲 Enviar teste";
  };
}
const foneAv = (a) => a.telefone || a.pedidos?.cliente_telefone || "";

// ======================================================================
// Mesas (QR Code)
// ======================================================================
let libQr = null;
function carregarQr() {
  return libQr ??= new Promise((ok, falha) => {
    if (window.qrcode) return ok(window.qrcode);
    const sc = document.createElement("script");
    sc.src = "./qrcode.js";
    sc.onload = () => ok(window.qrcode); sc.onerror = () => { libQr = null; falha(new Error("não carregou o gerador de QR Code")); };
    document.head.appendChild(sc);
  });
}

// ======================================================================
// Mesas: conta da mesa e "fechar mesa"
// ======================================================================
const FORMAS_MESA = [["dinheiro", "💵 Dinheiro"], ["cartao_entrega", "💳 Cartão"], ["pix_entrega", "💠 Pix"]];
async function contasMesas() {
  const { data, error } = await sb.from("pedidos").select("*").eq("tipo", "mesa").is("mesa_fechada_em", null).neq("status", "cancelado").order("criado_em").limit(500);
  if (error) throw error;
  const m = new Map();
  for (const p of data || []) { const k = String(p.mesa); const x = m.get(k) || { mesa: k, peds: [], total: 0, aPagar: 0, desde: p.criado_em }; x.peds.push(p); x.total += num(p.total);
    if (p.pagamento_status !== "pago" && p.pagamento !== "pago_app") x.aPagar += num(p.total); m.set(k, x); }
  return m;
}
// junta os itens iguais da mesa (2x Coca + 1x Coca = 3x Coca)
function itensDaMesa(peds) {
  const m = new Map();
  for (const p of peds) for (const it of p.itens || []) {
    const ads = (it.adicionais || []).map((a) => (a.quantidade > 1 ? a.quantidade + "x " : "") + a.nome).join(", ");
    const k = it.nome + "|" + ads + "|" + (it.observacao || "");
    const x = m.get(k) || { nome: it.nome, ads, obs: it.observacao || "", q: 0, v: 0 }; x.q += it.quantidade; x.v += num(it.total); m.set(k, x);
  }
  return [...m.values()];
}
function imprimirContaMesa(c, { forma = null } = {}) {
  const { papel } = confImp(), larg = areaUtil();
  const ln = (a, b, cls = "") => `<div class="ln ${cls}"><span>${a}</span><span>${b}</span></div>`;
  const taxas = c.peds.reduce((s, p) => s + num(p.taxa_entrega), 0), desc = c.peds.reduce((s, p) => s + num(p.desconto), 0);
  const agora = new Date();
  const w = quadroImpressao(papel); w.document.open();
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Conta mesa ${esc(c.mesa)}</title><style>
    @page { size: ${papel}mm auto; margin: 2mm; } * { box-sizing: border-box; }
    body { margin: 0; width: ${larg}mm; font: ${papel === "58" ? 12 : 13}px/1.35 Arial, Helvetica, sans-serif; color: #000; }
    .c { text-align: center; } h1 { font-size: 2.2em; margin: 1mm 0; text-align: center; } .loja { text-align: center; font-weight: 700; text-transform: uppercase; }
    .ln { display: flex; justify-content: space-between; gap: 2mm; padding: .6mm 0; } .ln span:last-child { white-space: nowrap; }
    .it { border-bottom: 1px dotted #888; } .ad { padding-left: 4mm; font-size: .9em; }
    .tot { font-weight: 900; font-size: 1.4em; border-top: 2px solid #000; margin-top: 1.5mm; padding-top: 1mm; }
    .pag { text-align: center; font-weight: 900; font-size: 1.2em; border: 2px solid #000; padding: 1.5mm; margin-top: 2mm; }
  </style></head><body>
    <div class="loja">${esc(loja.nome)}</div><h1>MESA ${esc(c.mesa)}</h1>
    <div class="c">${forma ? "CONTA FECHADA" : "CONFERÊNCIA DA CONTA"}<br>${dataBR(agora)} ${hora(agora)} · ${c.peds.length} pedido${c.peds.length === 1 ? "" : "s"} (${c.peds.map((p) => "#" + p.numero).join(", ")})</div><br>
    ${itensDaMesa(c.peds).map((i) => `<div class="it">${ln(`<b>${i.q}x</b> ${esc(i.nome)}`, brl(i.v))}${i.ads ? `<div class="ad">+ ${esc(i.ads)}</div>` : ""}</div>`).join("")}
    ${taxas ? ln("Taxas", brl(taxas)) : ""}${desc ? ln("Descontos", "−" + brl(desc)) : ""}
    ${ln("TOTAL", brl(c.total), "tot")}
    ${forma ? `<div class="pag">✓ PAGO · ${esc(NOMES_PAGAMENTO[forma] || forma)}</div>` : c.aPagar < c.total ? ln("Já pago", brl(c.total - c.aPagar)) + ln("<b>A PAGAR</b>", `<b>${brl(c.aPagar)}</b>`) : ""}
    <br><div class="c">Obrigado pela preferência! 😊</div></body></html>`);
  w.document.close(); mandarParaImpressora(w).catch(avisarImp);
}
async function abrirContaMesa(mesa, depois = () => {}) {
  let c;
  try { c = (await contasMesas()).get(String(mesa)); } catch (e) { return aviso(e.message, "erro"); }
  if (!c) return aviso(`A mesa ${mesa} está livre`, "info");
  const abertos = c.peds.filter((p) => !["entregue"].includes(p.status));
  const f = abrirModal(`<h2 style="margin:0 0 .2rem">🍽️ Mesa ${esc(c.mesa)}</h2>
    <p class="muted" style="margin:0 0 .6rem">Aberta às ${hora(c.desde)} · ${c.peds.length} pedido${c.peds.length === 1 ? "" : "s"}</p>
    <table class="t">${itensDaMesa(c.peds).map((i) => `<tr><td><b>${i.q}x</b> ${esc(i.nome)}${i.ads ? `<br><small class="muted">+ ${esc(i.ads)}</small>` : ""}</td><td class="num">${brl(i.v)}</td></tr>`).join("")}
      <tr><td><b>Total</b></td><td class="num"><b style="font-size:1.2rem">${brl(c.total)}</b></td></tr>
      ${c.aPagar < c.total ? `<tr><td>Já pago</td><td class="num">${brl(c.total - c.aPagar)}</td></tr><tr><td><b>A pagar</b></td><td class="num"><b>${brl(c.aPagar)}</b></td></tr>` : ""}</table>
    ${abertos.length ? `<p class="aviso" style="margin:.6rem 0 0">⚠ ${abertos.length} pedido(s) ainda não servido(s): ${abertos.map((p) => "#" + p.numero + " (" + esc(NOMES_STATUS[p.status]) + ")").join(", ")}</p>` : ""}
    <div style="display:flex;gap:.5rem;flex-wrap:wrap;margin-top:1rem"><button class="btn sec" data-conta>🖨 Imprimir conta</button></div>
    <h3 style="margin:1rem 0 .4rem">Fechar mesa — como pagou?</h3>
    <div class="seg">${(c.aPagar > 0 ? FORMAS_MESA : [["", "✓ Já está tudo pago"]]).map(([v, t]) => `<button data-fechar="${v}">${t}</button>`).join("")}</div>
    <label class="check" style="margin-top:.6rem"><input type="checkbox" id="impFech" checked> imprimir a conta ao fechar</label>
    <p class="muted" style="margin:.4rem 0 0;font-size:.85rem">Ao fechar, a mesa fica livre e o próximo cliente começa uma conta nova.</p>`, 520);
  f.querySelector("[data-conta]").onclick = () => imprimirContaMesa(c);
  f.querySelectorAll("[data-fechar]").forEach((b) => b.onclick = async () => {
    const forma = b.dataset.fechar || null, agora = new Date().toISOString();
    if (abertos.length && !(await confirmar(`Fechar a mesa ${esc(c.mesa)}?`, `Ainda tem pedido não servido. Os pedidos continuam no quadro da cozinha, só a conta é fechada.`, { botao: "Fechar mesa" }))) return;
    const ids = c.peds.map((p) => p.id), aPagarIds = c.peds.filter((p) => p.pagamento_status !== "pago" && p.pagamento !== "pago_app").map((p) => p.id);
    if (forma && aPagarIds.length) {
      const { error } = await sb.from("pedidos").update({ pagamento: forma, pagamento_status: "pago" }).in("id", aPagarIds);
      if (error) return aviso(error.message, "erro");
    }
    const { error } = await sb.from("pedidos").update({ mesa_fechada_em: agora }).in("id", ids);
    if (error) return aviso(error.message, "erro");
    if (f.querySelector("#impFech").checked) imprimirContaMesa(c, { forma: forma || c.peds[0].pagamento });
    f.remove(); aviso(`Mesa ${c.mesa} fechada — livre de novo`, "ok");
    carregarPedidos(); depois();
  });
}
let timerMesas = null;
async function telaMesas() {
  const base = enderecoSite();
  C().innerHTML = `<div class="topo-pag">${botaoMenu()}<h1>Mesas</h1></div>
    <div class="caixa"><h2>Mesas agora <small class="muted" style="font-weight:400">· toque numa mesa ocupada para ver a conta e fechar</small></h2><div id="mapaMesas" class="mapa-mesas"><p class="muted">Carregando…</p></div></div>
    <div class="caixa"><h2>Configuração</h2>
      <label class="check"><input type="checkbox" id="mAtiva" ${loja.aceita_mesa ? "checked" : ""}><b>Aceitar pedidos pelo QR Code da mesa</b></label>
      <p class="muted">O cliente aponta a câmera, abre o cardápio já com o número da mesa e pede sem precisar de endereço. O pedido chega no quadro com <b>🍽️ MESA</b> em destaque e é pago no caixa.</p>
      <div style="display:flex;gap:.6rem;align-items:end;flex-wrap:wrap"><div><label class="rot">Quantas mesas</label><input class="campo curto" id="mQtd" inputmode="numeric" value="${loja.qtd_mesas || 10}"></div>
        <button class="btn" id="mSalvar">Salvar</button><button class="btn sec" id="mImprimir">🖨 Imprimir QR Codes</button></div>
    </div>
    <div class="caixa"><h2>QR Codes</h2><div id="gradeQr" class="grade-qr"><p class="muted">Gerando…</p></div></div>`;
  const desenharQr = async () => {
    const n = Math.min(200, Math.max(1, parseInt($("#mQtd").value) || 10));
    try {
      const qrcode = await carregarQr();
      $("#gradeQr").innerHTML = Array.from({ length: n }, (_, k) => {
        const url = `${base}?mesa=${k + 1}`, q = qrcode(0, "M"); q.addData(url); q.make();
        return `<div class="qr"><div class="qr-loja">${esc(loja.nome)}</div>${q.createSvgTag({ cellSize: 5, margin: 2, scalable: true })}<b>MESA ${k + 1}</b><small>Aponte a câmera e faça seu pedido</small></div>`;
      }).join("");
    } catch (e) { $("#gradeQr").innerHTML = `<p class="erro">${esc(e.message)}</p>`; }
  };
  desenharQr();
  $("#mQtd").onchange = desenharQr;
  const desenharMapa = async () => {
    if (aba !== "mesas" || !$("#mapaMesas")) { clearInterval(timerMesas); return; }
    let contas; try { contas = await contasMesas(); } catch (e) { $("#mapaMesas").innerHTML = `<p class="erro">${esc(e.message)}</p>`; return; }
    const n = Math.max(loja.qtd_mesas || 10, ...[...contas.keys()].map(Number).filter(Number.isFinite));
    const extras = [...contas.keys()].filter((k) => !/^\d+$/.test(k));
    $("#mapaMesas").innerHTML = [...Array.from({ length: n }, (_, k) => String(k + 1)), ...extras].map((k) => { const c = contas.get(k);
      return `<button class="mesa ${c ? "ocupada" : ""}" data-mesa="${esc(k)}" ${c ? "" : "disabled"}><b>${esc(k)}</b>${c ? `<span>${brl(c.total)}</span><small>desde ${hora(c.desde)}${c.aPagar < c.total ? " · parte paga" : ""}</small>` : `<small>livre</small>`}</button>`; }).join("");
    $("#mapaMesas").querySelectorAll("[data-mesa]").forEach((b) => b.onclick = () => abrirContaMesa(b.dataset.mesa, desenharMapa));
  };
  clearInterval(timerMesas); desenharMapa(); timerMesas = setInterval(desenharMapa, 15000);
  $("#mSalvar").onclick = async () => {
    const qtd = Math.min(200, Math.max(1, parseInt($("#mQtd").value) || 10));
    const { error } = await sb.from("loja").update({ aceita_mesa: $("#mAtiva").checked, qtd_mesas: qtd }).eq("id", 1);
    if (error) return aviso(error.message, "erro");
    await carregarLoja(); aviso("Mesas salvas", "ok");
  };
  $("#mImprimir").onclick = () => {
    const w = quadroImpressao();
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>QR Codes das mesas</title><style>
      body{font-family:system-ui,sans-serif;margin:0}.g{display:grid;grid-template-columns:repeat(3,1fr);gap:6mm;padding:6mm}
      .qr{border:1px dashed #999;border-radius:4mm;padding:4mm;text-align:center;break-inside:avoid}.qr svg{width:100%;height:auto}
      .qr-loja{font-weight:700;font-size:12pt}.qr b{display:block;font-size:20pt;margin-top:1mm}.qr small{font-size:9pt;color:#444}</style></head>
      <body><div class="g">${$("#gradeQr").innerHTML}</div></body></html>`);
    w.document.close(); mandarParaImpressora(w, false, { papel: 0 }).catch(avisarImp); // folha A4 comum
  };
}

// ======================================================================
// WhatsApp automático (Z-API)
// ======================================================================
// ======================================================================
// Apps de delivery (iFood, 99Food, Keeta): pedidos entram sozinhos no painel
// ======================================================================
const INFO_APPS = {
  ifood: { nome: "iFood", cor: "#ea1d2c", ajuda: `<ol style="margin:.3rem 0 .4rem;padding-left:1.2rem">
      <li>Crie a conta em <a href="https://developer.ifood.com.br" target="_blank" rel="noopener">developer.ifood.com.br</a> com o CNPJ (o iFood pede CNPJ com atividade de tecnologia).</li>
      <li>Em <b>Meus apps</b>, crie um app <b>Centralizado</b> e marque os módulos Order e Merchant.</li>
      <li>Cole aqui o <b>Client ID</b> e o <b>Client Secret</b>. Antes da aprovação, use as chaves do app de teste e a loja de teste.</li>
      <li>Peça a <b>homologação</b>. Depois de aprovado, autorize a sua loja no Portal do Parceiro e cole o <b>ID da loja (merchant id)</b>.</li></ol>` },
  "99food": { nome: "99Food", cor: "#ffb800", od: true, ajuda: `<ol style="margin:.3rem 0 .4rem;padding-left:1.2rem">
      <li>No <a href="https://developer-food.99app.com" target="_blank" rel="noopener">portal da 99Food</a>, em <b>Gerenciamento de aplicativo</b>, crie o aplicativo e vincule a loja.</li>
      <li><b>Client ID</b> = <b>AppID_AppShopId</b> (o ID do app, um sublinhado e o ID da loja no app). <b>Client Secret</b> = a chave secreta do app.</li>
      <li>Endereço da API: <b>https://openapi.99food.com/v4/opendelivery</b> (já vem preenchido). Não precisa de webhook: o sistema busca os pedidos a cada 30 s.</li></ol>` },
  aiqfome: { nome: "aiqfome", cor: "#7b1fa2", semLoja: true, ajuda: `<ol style="margin:.3rem 0 .4rem;padding-left:1.2rem">
      <li>No <a href="https://developer.aiqfome.com" target="_blank" rel="noopener">portal de desenvolvedor do aiqfome</a>, em <b>Meus aplicativos</b>, abra o app e copie o <b>Client ID</b> e o <b>Client Secret</b> para cá. Clique em <b>Salvar</b>.</li>
      <li>Clique em <b>Autorizar loja no aiqfome</b> e entre com o <b>e-mail do dono da loja no aiqfome</b>. Volta sozinho para cá já conectado.</li>
      <li>Enquanto o app não for aprovado (homologação), só a loja de teste funciona.</li></ol>` },
  keeta: { nome: "Keeta", cor: "#ffd000", od: true, ajuda: `<p style="margin:.3rem 0">A Keeta usa o padrão <b>Open Delivery</b>. Cadastre o sistema como <b>Software Service</b> no portal de desenvolvedor da Keeta (api-docs.mykeeta.com) para receber o <b>Client ID</b> e o <b>Client Secret</b>. Autorize a sua loja e cadastre o endereço de aviso (webhook) abaixo.</p>` },
};
async function telaApps() {
  C().innerHTML = `<div class="topo-pag">${botaoMenu()}<h1>Apps de delivery</h1></div><p class="muted">Carregando…</p>`;
  const [{ data: cfgs, error }, { data: logs }] = await Promise.all([
    sb.from("integracoes").select("plataforma,ativo,client_id,client_secret,merchant_id,base_url,confirmar_auto,ultimo_sync,ultimo_erro,ultimo_erro_em").order("plataforma"),
    sb.from("integracao_log").select("*").order("id", { ascending: false }).limit(40)]);
  if (error) { C().innerHTML = `<div class="topo-pag">${botaoMenu()}<h1>Apps de delivery</h1></div><p class="erro">Rode a atualização do banco (migração 13) para usar esta tela. ${esc(error.message)}</p>`; return; }
  const porApp = Object.fromEntries((cfgs || []).map((c) => [c.plataforma, c]));
  const webhook = (pl) => `${SUPABASE_URL}/functions/v1/integracoes?plataforma=${pl}`;
  const quando = (t) => { if (!t) return "nunca"; const s = Math.round((Date.now() - new Date(t)) / 1000); return s < 90 ? `há ${s} s` : s < 5400 ? `há ${Math.round(s / 60)} min` : new Date(t).toLocaleString("pt-BR"); };
  const cartao = (pl) => { const c = porApp[pl] || {}, i = INFO_APPS[pl];
    const estado = !c.ativo ? `<span class="badge">desligado</span>` : c.ultimo_erro ? `<span class="badge perigo">com erro</span>` : c.ultimo_sync ? `<span class="badge ok">conectado</span>` : `<span class="badge alerta">aguardando</span>`;
    return `<div class="caixa" data-app="${pl}"><h2><span><span style="display:inline-block;width:.8rem;height:.8rem;border-radius:50%;background:${i.cor};margin-right:.4rem"></span>${i.nome}</span> ${estado}</h2>
      <details ${c.client_id ? "" : "open"}><summary class="muted" style="cursor:pointer">Como conseguir as chaves</summary>${i.ajuda}</details>
      <div class="grade2">
        <div><label class="rot">Client ID</label><input class="campo" data-k="client_id" value="${esc(c.client_id || "")}" autocomplete="off"></div>
        <div><label class="rot">Client Secret</label><input class="campo" data-k="client_secret" type="password" autocomplete="new-password" placeholder="${c.client_secret ? "•••••• salvo (digite para trocar)" : ""}"></div>
        ${i.semLoja ? "" : `<div><label class="rot">ID da loja no ${i.nome} <span class="muted">(merchant id)</span></label><input class="campo" data-k="merchant_id" value="${esc(c.merchant_id || "")}"></div>`}
        ${i.od ? `<div><label class="rot">Endereço da API (Open Delivery)</label><input class="campo" data-k="base_url" value="${esc(c.base_url || "")}" placeholder="https://…"></div>` : "<div></div>"}
      </div>
      ${i.od ? `<label class="rot">Endereço de aviso (webhook) para cadastrar no ${i.nome}</label><div style="display:flex;gap:.4rem"><input class="campo" readonly value="${esc(webhook(pl))}"><button class="btn sec peq" data-copiar-wh="${pl}">Copiar</button></div>` : ""}
      <div style="display:flex;gap:1.2rem;flex-wrap:wrap;margin-top:.6rem">
        <label class="check"><input type="checkbox" data-k="confirmar_auto" ${c.confirmar_auto !== false ? "checked" : ""}>Aceitar pedidos automaticamente</label>
        <label class="check"><input type="checkbox" data-k="ativo" ${c.ativo ? "checked" : ""}><b>Integração ligada</b></label></div>
      <p class="muted" style="font-size:.85rem;margin:.4rem 0">Última busca: ${quando(c.ultimo_sync)}${c.ultimo_erro ? ` · <span style="color:var(--perigo)">Erro ${quando(c.ultimo_erro_em)}: ${esc(c.ultimo_erro)}</span>` : ""}</p>
      <div style="display:flex;gap:.5rem;flex-wrap:wrap"><button class="btn" data-salvar-app>Salvar</button>${pl === "aiqfome" ? `<button class="btn sec" data-autorizar-aiq>🔑 Autorizar loja no aiqfome</button>` : ""}<button class="btn sec" data-testar-app>🔌 Testar conexão</button></div>
      <div class="erro" data-msg></div></div>`; };
  C().innerHTML = `<div class="topo-pag">${botaoMenu()}<h1>Apps de delivery</h1></div>
    <div class="caixa"><p style="margin:0">Com a integração ligada, os pedidos do app <b>entram sozinhos</b> na tela de Pedidos (a cada 30 s), são impressos como os outros e cada botão do painel (aceitar, pronto, saiu, cancelar) avisa o app. Nos pedidos com <b>entrega própria</b>, o entregador finaliza no link dele <b>com o código do cliente</b>, conferido no próprio iFood.</p>
      <p class="muted" style="margin:.5rem 0 0;font-size:.88rem">As chaves ficam guardadas no seu banco e só o dono da loja vê. Cancelamentos feitos no app também aparecem aqui.</p></div>
    ${["ifood", "aiqfome", "99food", "keeta"].map(cartao).join("")}
    <div class="caixa"><h2>Registro <button class="btn sec peq" id="appsAtualizar">↻ Atualizar</button></h2>
      ${(logs || []).length ? `<div class="rolagem"><table class="t"><tr><th>Quando</th><th>App</th><th>O quê</th><th>Detalhe</th></tr>${logs.map((l) => `<tr><td style="white-space:nowrap">${new Date(l.em).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}</td><td>${esc(INFO_APPS[l.plataforma]?.nome || l.plataforma || "")}</td><td>${l.ok ? "✓" : "✗"} ${esc(l.acao || "")}</td><td style="font-size:.85rem">${esc(l.detalhe || "")}</td></tr>`).join("")}</table></div>` : `<p class="vazio">Nada ainda.</p>`}</div>`;
  $("#appsAtualizar").onclick = telaApps;
  C().querySelectorAll("[data-copiar-wh]").forEach((b) => b.onclick = async () => { try { await navigator.clipboard.writeText(webhook(b.dataset.copiarWh)); aviso("Copiado", "ok"); } catch { prompt("Copie:", webhook(b.dataset.copiarWh)); } });
  C().querySelectorAll("[data-app]").forEach((box) => {
    const pl = box.dataset.app, msg = box.querySelector("[data-msg]");
    const ler = () => { const d = {}; box.querySelectorAll("[data-k]").forEach((i) => { const k = i.dataset.k; if (i.type === "checkbox") d[k] = i.checked; else if (k === "client_secret") { if (i.value.trim()) d[k] = i.value.trim(); } else d[k] = i.value.trim() || null; }); return d; };
    box.querySelector("[data-salvar-app]").onclick = async () => {
      const d = ler();
      if (d.ativo && !(d.client_id && (d.client_secret || porApp[pl]?.client_secret))) { msg.textContent = "Para ligar, preencha o Client ID e o Client Secret."; return; }
      if (d.ativo && pl === "aiqfome" && !porApp[pl]?.ativo) d.ativo = false; // liga sozinha depois de autorizar
      if (d.ativo && INFO_APPS[pl].od && !d.base_url) { msg.textContent = "Preencha o endereço da API do app."; return; }
      const { error } = await sb.from("integracoes").update({ ...d, token: null, token_expira: null, atualizado_em: new Date().toISOString() }).eq("plataforma", pl);
      if (error) { msg.textContent = error.message; return; }
      msg.textContent = ""; aviso(`${INFO_APPS[pl].nome} salvo${d.ativo ? " e ligado" : ""}`, "ok"); telaApps();
    };
    const aut = box.querySelector("[data-autorizar-aiq]");
    if (aut) aut.onclick = async () => {
      const d = ler(), c = { ...(porApp.aiqfome || {}) };
      if (location.hostname !== "marmitariacentral.com.br" || location.protocol !== "https:") { msg.textContent = "Abra o painel pelo endereço seguro https://marmitariacentral.com.br/painel.html (com cadeado) para autorizar."; return; }
      if (!d.client_id || !(d.client_secret || c.client_secret)) { msg.textContent = "Cole o Client ID e o Client Secret antes de autorizar."; return; }
      // salva as chaves digitadas antes de ir para o login do aiqfome
      const novo = { client_id: d.client_id, confirmar_auto: d.confirmar_auto, ...(d.client_secret ? { client_secret: d.client_secret } : {}) };
      if (d.client_id !== c.client_id || d.client_secret) {
        const { error } = await sb.from("integracoes").update({ ...novo, token: null, token_expira: null, atualizado_em: new Date().toISOString() }).eq("plataforma", "aiqfome");
        if (error) { msg.textContent = error.message; return; }
        c.client_id = d.client_id;
      }
      const st = crypto.randomUUID();
      try { localStorage.setItem("aiqfomeState", st); } catch {}
      const q = new URLSearchParams({ client_id: c.client_id, response_type: "code", redirect_uri: "https://marmitariacentral.com.br/aiqfome.html",
        scope: "aqf:order:read aqf:order:create aqf:store:read aqf:store:create aqf:menu:read aqf:menu:create", state: st, choose_tenants: "true" });
      location.href = "https://id.magalu.com/login?" + q.toString();
    };
    box.querySelector("[data-testar-app]").onclick = async (e) => {
      const b = e.target; b.disabled = true; b.textContent = "Testando…"; msg.textContent = "";
      try {
        const r = await chamarFuncao("integracoes", { acao: "testar", plataforma: pl });
        const j = await r.json().catch(() => ({}));
        if (j.ok) { msg.style.color = "var(--ok, #16a34a)"; msg.textContent = "✓ " + (j.info || "Conectado"); } else { msg.style.color = ""; msg.textContent = j.erro || `Falhou (${r.status}). Salve as chaves antes de testar.`; }
      } catch { msg.style.color = ""; msg.textContent = "Não consegui falar com o servidor."; }
      b.disabled = false; b.textContent = "🔌 Testar conexão";
    };
  });
}

async function telaWhatsapp() {
  C().innerHTML = `<div class="topo-pag">${botaoMenu()}<h1>WhatsApp automático</h1></div><div id="wCorpo"><p class="muted">Carregando…</p></div>`;
  const [{ data: cfg }, { data: log }] = await Promise.all([
    sb.from("config_privada").select("*").eq("id", 1).maybeSingle(),
    sb.from("mensagens_whatsapp").select("*").order("criado_em", { ascending: false }).limit(40),
  ]);
  const ids = [...new Set((log || []).map((m) => m.pedido_id).filter(Boolean))];
  const { data: ps } = ids.length ? await sb.from("pedidos").select("id,numero,cliente_nome").in("id", ids) : { data: [] };
  const porId = new Map((ps || []).map((p) => [p.id, p]));
  const msgs = { ...(loja.mensagens_auto || {}) };
  const tipoSalvo = cfg?.zapi_token ? (cfg?.zapi_tipo || "omni") : null;
  const conectado = !!(cfg?.zapi_token && (tipoSalvo === "evolution" ? cfg?.evo_url : cfg?.zapi_instancia));
  $("#wCorpo").innerHTML = `
    <div class="caixa"><h2>Envio automático</h2>
      <label class="chave-grande"><input type="checkbox" id="wAtivo" ${loja.whatsapp_auto ? "checked" : ""} ${conectado ? "" : "disabled"}>
        <span><b>${loja.whatsapp_auto ? "✅ Ligado" : "Desligado"}</b> — o cliente recebe uma mensagem a cada mudança no pedido</span></label>
      ${conectado ? "" : `<p class="aviso-som" style="margin-top:.6rem"><span>Primeiro conecte o WhatsApp logo abaixo.</span></p>`}
      <p class="muted" style="margin-bottom:0">Não envia para pedidos do iFood/aiqfome/Keeta/99Food, pedidos de mesa ou sem telefone.</p></div>
    <div class="caixa"><h2>Conectar o WhatsApp ${conectado ? `<span class="badge ok">configurado</span>` : `<span class="badge alerta">não conectado</span>`}</h2>
      <div class="seg" style="max-width:520px;margin-bottom:.7rem">${[["evolution", "Evolution (grátis, PC da loja)"], ["omni", "Z-API Omni"], ["classica", "Z-API clássica"]].map(([v, t]) => `<button data-ztipo="${v}" class="${(tipoSalvo || "evolution") === v ? "ativo" : ""}">${t}</button>`).join("")}</div>
      <div id="zEvo" class="${(tipoSalvo || "evolution") === "evolution" ? "" : "oculto"}">
        <ol class="passos-z"><li>No PC da loja, instale o <b>Docker Desktop</b> e rode o <b>INSTALAR.bat</b> da pasta <b>WhatsApp-Marmitaria</b>.</li>
          <li>Ele mostra a <b>chave</b> (e já copia). Cole aqui e clique em <b>Salvar conexão</b>.</li>
          <li>Em até 1 minuto o PC aparece como <b>online</b>. Clique em <b>Conectar WhatsApp</b> e leia o QR Code no celular da loja (WhatsApp → Aparelhos conectados).</li></ol>
        <div class="grade2"><div><label class="rot">Chave da Evolution</label><input class="campo" id="eKey" type="password" autocomplete="off" placeholder="${tipoSalvo === "evolution" ? "salva ✓ (cole para trocar)" : "cole a chave que o INSTALAR mostrou"}"></div><div></div></div>
        ${tipoSalvo === "evolution" ? `<div class="evo-status" id="evoStatus"><p class="muted" style="margin:0">Verificando o PC…</p></div>` : ""}</div>
      <div id="zOmni" class="${tipoSalvo === "omni" ? "" : "oculto"}">
        <ol class="passos-z"><li>Em <b>Mensageria → Conexões</b>, abra <b>Detalhes</b> da conexão e copie o <b>ID do canal</b>.</li>
          <li>No menu <b>Segurança</b> da Z-API Omni, gere/copie a <b>Secret Key</b> (se não achar, use o <b>Token</b> que aparece nos Detalhes da conexão).</li></ol>
        <div class="grade2"><div><label class="rot">ID do canal</label><input class="campo" id="oId" autocomplete="off" placeholder="${cfg?.zapi_tipo !== "classica" && cfg?.zapi_instancia ? "salvo ✓ (cole para trocar)" : ""}"></div>
          <div><label class="rot">Secret Key (ou Token do canal)</label><input class="campo" id="oKey" type="password" autocomplete="off" placeholder="${cfg?.zapi_tipo !== "classica" && cfg?.zapi_token ? "salvo ✓ (cole para trocar)" : ""}"></div></div></div>
      <div id="zClassica" class="${tipoSalvo === "classica" ? "" : "oculto"}">
      <ol class="passos-z">
        <li>Crie a instância em <a href="https://z-api.io" target="_blank" rel="noopener">z-api.io</a> e leia o <b>QR Code</b> com o WhatsApp da loja.</li>
        <li>Copie o <b>ID da instância</b> e o <b>Token da instância</b>. Em <b>Segurança</b>, copie o <b>Client-Token</b> da conta.</li></ol>
      <div class="grade3"><div><label class="rot">ID da instância</label><input class="campo" id="zInst" autocomplete="off" placeholder="${cfg?.zapi_tipo === "classica" && cfg?.zapi_instancia ? "salvo ✓ (cole para trocar)" : ""}"></div>
        <div><label class="rot">Token da instância</label><input class="campo" id="zTok" type="password" autocomplete="off" placeholder="${cfg?.zapi_tipo === "classica" && cfg?.zapi_token ? "salvo ✓ (cole para trocar)" : ""}"></div>
        <div><label class="rot">Client-Token (Segurança)</label><input class="campo" id="zCli" type="password" autocomplete="off" placeholder="${cfg?.zapi_client_token ? "salvo ✓ (cole para trocar)" : ""}"></div></div></div>
      <div class="erro" id="zErro"></div><button class="btn" id="zSalvar">Salvar conexão</button>
      <div style="display:flex;gap:.5rem;align-items:end;margin-top:1rem;flex-wrap:wrap"><div><label class="rot">Testar: enviar para</label><input class="campo" id="zTel" inputmode="tel" placeholder="43 99999-9999"></div>
        <button class="btn sec" id="zTeste" ${conectado ? "" : "disabled"}>📲 Enviar mensagem de teste</button></div></div>
    <div class="caixa"><h2>Mensagens</h2>
      <p class="muted" style="margin-top:0">Palavras entre chaves são trocadas sozinhas: <code>{nome}</code> <code>{numero}</code> <code>{total}</code> <code>{link}</code> <code>{tempo}</code> <code>{entregador}</code> <code>{motivo}</code> <code>{pix}</code> (chave e valor do Pix, quando o cliente escolhe Pix) <code>{codigo}</code> (código de entrega). Deixe uma mensagem vazia para não enviar naquele momento.</p>
      ${Object.keys(MSG_WHATS_PADRAO).map((st) => `<div class="msg-st"><div class="cab"><b>${MSG_WHATS_ROTULO[st]}</b><button class="link" data-padrao="${st}" style="color:var(--suave)">restaurar padrão</button></div>
        <textarea class="campo" rows="3" data-msg="${st}">${esc(msgs[st] ?? MSG_WHATS_PADRAO[st])}</textarea></div>`).join("")}
      <button class="btn" id="mSalvarTxt">Salvar mensagens</button></div>
    <div class="caixa"><h2>Últimos envios</h2>${(log || []).length ? `<table class="t"><tr><th>Quando</th><th>Pedido</th><th>Mensagem</th><th>Situação</th></tr>${log.map((m) => `<tr>
      <td>${dataBR(m.criado_em)} ${hora(m.criado_em)}</td><td>#${porId.get(m.pedido_id)?.numero ?? "—"} ${esc(porId.get(m.pedido_id)?.cliente_nome || "")}</td>
      <td>${esc(MSG_WHATS_ROTULO[m.status] || m.status)}</td><td>${m.ok ? `<span class="badge ok">✓ enviada</span>` : m.ok === false ? `<span class="badge perigo" title="${esc(m.erro || "")}">erro: ${esc((m.erro || "").slice(0, 60))}</span>` : `<span class="badge">enviando…</span>`}</td></tr>`).join("")}</table>`
      : `<p class="vazio">Nenhuma mensagem enviada ainda.</p>`}</div>`;

  $("#wAtivo").onchange = async (e) => {
    const { error } = await sb.from("loja").update({ whatsapp_auto: e.target.checked, site_url: enderecoSite() }).eq("id", 1);
    if (error) { e.target.checked = !e.target.checked; return aviso(error.message, "erro"); }
    await carregarLoja(); telaWhatsapp(); aviso(e.target.checked ? "WhatsApp automático ligado" : "WhatsApp automático desligado", "ok");
  };
  let zTipo = tipoSalvo || "evolution";
  C().querySelectorAll("[data-ztipo]").forEach((b) => b.onclick = () => {
    zTipo = b.dataset.ztipo; C().querySelectorAll("[data-ztipo]").forEach((x) => x.classList.toggle("ativo", x === b));
    $("#zEvo").classList.toggle("oculto", zTipo !== "evolution");
    $("#zOmni").classList.toggle("oculto", zTipo !== "omni"); $("#zClassica").classList.toggle("oculto", zTipo !== "classica");
  });
  if (tipoSalvo === "evolution") painelEvolution();
  $("#zSalvar").onclick = async () => {
    const d = { url_funcao: `${SUPABASE_URL}/functions/v1/avisar-whatsapp`, chave_anon: SUPABASE_ANON_KEY };
    d.zapi_tipo = zTipo;
    const trocouTipo = tipoSalvo !== zTipo;
    if (zTipo === "evolution") {
      const k = $("#eKey").value.trim();
      if (trocouTipo && !k) return $("#zErro").textContent = "Cole a chave que o INSTALAR.bat mostrou no PC.";
      if (k && k.length < 16) return $("#zErro").textContent = "Essa chave está curta demais — copie de novo pelo VER-CHAVE.bat.";
      d.zapi_instancia = "marmitaria"; if (k) d.zapi_token = k;
      if (trocouTipo) { d.evo_url = null; d.evo_visto_em = null; }
    } else {
      const omni = zTipo === "omni";
      const inst = (omni ? $("#oId") : $("#zInst")).value.trim(), tok = (omni ? $("#oKey") : $("#zTok")).value.trim(), cli = $("#zCli").value.trim();
      if (inst) d.zapi_instancia = inst; if (tok) d.zapi_token = tok; if (cli && !omni) d.zapi_client_token = cli;
      if ((!cfg?.zapi_instancia || trocouTipo) && (!inst || !tok)) return $("#zErro").textContent = omni ? "Cole o ID do canal e a Secret Key." : "Cole o ID e o Token da instância.";
    }
    const { error } = await sb.from("config_privada").update(d).eq("id", 1);
    if (error) return $("#zErro").textContent = error.message;
    await sb.from("loja").update({ site_url: enderecoSite() }).eq("id", 1);
    aviso("Conexão salva", "ok"); telaWhatsapp();
  };
  $("#zTeste").onclick = async () => {
    const tel = $("#zTel").value.replace(/\D/g, "");
    if (tel.length < 10) return aviso("Digite o número com DDD", "erro");
    const b = $("#zTeste"); b.disabled = true; b.textContent = "Enviando…";
    try {
      const r = await chamarFuncao("avisar-whatsapp", { teste: true, telefone: tel });
      const res = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(res.erro || "Falhou");
      aviso("Mensagem de teste enviada! Confira o WhatsApp.", "ok");
    } catch (e) { aviso("Não enviou: " + e.message, "erro"); }
    b.disabled = false; b.textContent = "📲 Enviar mensagem de teste";
  };
  C().querySelectorAll("[data-padrao]").forEach((b) => b.onclick = () => { C().querySelector(`[data-msg="${b.dataset.padrao}"]`).value = MSG_WHATS_PADRAO[b.dataset.padrao]; });
  $("#mSalvarTxt").onclick = async () => {
    const novo = {};
    C().querySelectorAll("[data-msg]").forEach((t) => { const v = t.value.trim(); if (v !== MSG_WHATS_PADRAO[t.dataset.msg]) novo[t.dataset.msg] = v; });
    const { error } = await sb.from("loja").update({ mensagens_auto: novo }).eq("id", 1);
    if (error) return aviso(error.message, "erro");
    await carregarLoja(); aviso("Mensagens salvas", "ok");
  };
}

// --- Evolution API: estado do PC, QR Code e desconectar ---
async function chamarWhats(corpo) {
  const r = await chamarFuncao("avisar-whatsapp", corpo);
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.erro || `Falhou (${r.status})`);
  return d;
}

async function painelEvolution() {
  const caixa = () => document.getElementById("evoStatus");
  if (!caixa()) return;
  let d;
  try { d = await chamarWhats({ evo: "estado" }); } catch (e) { if (caixa()) caixa().innerHTML = `<p class="erro">${esc(e.message)}</p>`; return; }
  if (!caixa()) return;
  const visto = d.visto_em ? new Date(d.visto_em) : null;
  const minutos = visto ? Math.round((Date.now() - visto) / 60000) : null;
  const sinal = visto ? (minutos < 1 ? "agora há pouco" : `há ${minutos} min`) : "nunca";
  let html;
  if (!d.tem_url) html = `<p class="linha-evo">🔴 <b>O PC ainda não apareceu.</b> Rode o <b>INSTALAR.bat</b> no PC da loja e confira se a chave colada aqui é a mesma (VER-CHAVE.bat). Ele aparece em até 1 minuto.</p>
      <button class="btn sec peq" id="evoAtualizar">↻ Verificar de novo</button>`;
  else if (d.estado === "offline") html = `<p class="linha-evo">🟠 <b>PC sem resposta</b> — último sinal ${sinal}.<br><span class="muted">${esc(d.erro || "")}</span></p>
      <button class="btn sec peq" id="evoAtualizar">↻ Verificar de novo</button>`;
  else if (d.estado === "open") html = `<p class="linha-evo">🟢 <b>WhatsApp conectado</b> · PC online (sinal ${sinal})</p>
      <button class="btn perigo peq" id="evoSair">Desconectar o WhatsApp</button>`;
  else html = `<p class="linha-evo">🟡 PC online (sinal ${sinal}) · <b>WhatsApp não conectado</b></p>
      <button class="btn" id="evoConectar">📱 Conectar WhatsApp (QR Code)</button><div id="evoQr"></div>`;
  caixa().innerHTML = html;
  const at = document.getElementById("evoAtualizar"); if (at) at.onclick = () => { caixa().innerHTML = `<p class="muted" style="margin:0">Verificando o PC…</p>`; painelEvolution(); };
  const sair = document.getElementById("evoSair");
  if (sair) sair.onclick = async () => {
    if (!(await confirmar("Desconectar o WhatsApp?", "As mensagens automáticas param até você ler o QR Code de novo.", { botao: "Desconectar", perigo: true }))) return;
    try { await chamarWhats({ evo: "sair" }); aviso("WhatsApp desconectado", "ok"); } catch (e) { aviso(e.message, "erro"); }
    painelEvolution();
  };
  const con = document.getElementById("evoConectar");
  if (con) con.onclick = () => lerQrEvolution(con);
}

async function lerQrEvolution(botao) {
  const area = document.getElementById("evoQr");
  botao.disabled = true; botao.textContent = "Gerando QR Code…";
  const inicio = Date.now(); let ultimoQr = 0;
  const mostrar = (qr) => { area.innerHTML = qr
    ? `<div class="qr-evo"><img src="${qr.startsWith("data:") ? qr : "data:image/png;base64," + qr}" alt="QR Code"><p>No celular da loja: <b>WhatsApp → ⋮ (ou Configurações) → Aparelhos conectados → Conectar um aparelho</b> e aponte para este código.</p></div>`
    : `<p class="muted">Esperando o QR Code…</p>`; };
  try {
    while (document.getElementById("evoQr") && Date.now() - inicio < 180000) {
      if (Date.now() - ultimoQr > 25000) {
        const d = await chamarWhats({ evo: "conectar" });
        if (d.estado === "open") break;
        if (d.estado === "offline") throw new Error(d.erro || "PC sem resposta");
        mostrar(d.qr); ultimoQr = Date.now(); botao.textContent = "Aguardando a leitura…";
      }
      await new Promise((r) => setTimeout(r, 3000));
      const e = await chamarWhats({ evo: "estado" });
      if (e.estado === "open") break;
    }
    if (!document.getElementById("evoQr")) return;
    if (Date.now() - inicio >= 180000) { aviso("O QR Code expirou. Clique em Conectar de novo.", "erro"); return painelEvolution(); }
    aviso("WhatsApp conectado! 🎉", "ok"); telaWhatsapp();
  } catch (e) { aviso("Não conectou: " + e.message, "erro"); painelEvolution(); }
}

// ======================================================================
// Histórico de pedidos
// ======================================================================
const histFiltro = { periodo: "7", de: "", ate: "", status: "", canal: "", busca: "" };
function intervaloHistorico() {
  const f = histFiltro, d0 = hoje0();
  if (f.periodo === "hoje") return [d0, null];
  if (f.periodo === "ontem") { const a = new Date(d0); a.setDate(a.getDate() - 1); return [a, d0]; }
  if (f.periodo === "custom") {
    const de = f.de ? new Date(f.de + "T00:00:00") : new Date(d0.getTime() - 30 * 864e5);
    const ate = f.ate ? new Date(new Date(f.ate + "T00:00:00").getTime() + 864e5) : null;
    return [de, ate];
  }
  const a = new Date(d0); a.setDate(a.getDate() - (Number(f.periodo) - 1)); return [a, null];
}
async function telaHistorico() {
  const f = histFiltro;
  const canais = [["", "Todos os canais"], ["cardapio", "Cardápio digital"], ["balcao", "Balcão / telefone"], ["mesa", "Mesa (QR Code)"], ...APPS_DELIVERY.map((a) => [a, CANAIS[a]?.nome || a])];
  C().innerHTML = `<div class="topo-pag">${botaoMenu()}<h1>Histórico de pedidos</h1></div>
    <div class="caixa">
      <div class="hist-filtros">
        <div><label class="rot">Período</label><select class="campo" id="hPer">${[["hoje", "Hoje"], ["ontem", "Ontem"], ["7", "Últimos 7 dias"], ["30", "Últimos 30 dias"], ["90", "Últimos 90 dias"], ["custom", "Escolher datas…"]]
          .map(([v, t]) => `<option value="${v}" ${f.periodo === v ? "selected" : ""}>${t}</option>`).join("")}</select></div>
        <div id="hDatas" class="${f.periodo === "custom" ? "" : "oculto"}" style="display:flex;gap:.5rem">
          <div><label class="rot">De</label><input class="campo" type="date" id="hDe" value="${f.de}"></div>
          <div><label class="rot">Até</label><input class="campo" type="date" id="hAte" value="${f.ate}"></div></div>
        <div><label class="rot">Situação</label><select class="campo" id="hSt">${[["", "Todas"], ["entregue", "Entregues"], ["cancelado", "Cancelados"], ["andamento", "Em andamento"]]
          .map(([v, t]) => `<option value="${v}" ${f.status === v ? "selected" : ""}>${t}</option>`).join("")}</select></div>
        <div><label class="rot">Canal</label><select class="campo" id="hCanal">${canais.map(([v, t]) => `<option value="${v}" ${f.canal === v ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></div>
        <div class="busca"><label class="rot">Buscar</label><input class="campo" id="hBusca" placeholder="Nº do pedido, nome ou telefone" value="${esc(f.busca)}"></div>
      </div>
      <div id="hResumo"></div>
      <div id="hLista"><p class="muted">Carregando…</p></div>
    </div>`;
  let lista = [];
  const desenhar = () => {
    const t = f.busca.trim().toLowerCase(), dig = t.replace(/\D/g, "");
    const vis = lista.filter((p) => {
      if (f.status === "andamento" ? ["entregue", "cancelado"].includes(p.status) : f.status && p.status !== f.status) return false;
      if (f.canal && (p.canal || "cardapio") !== f.canal) return false;
      if (!t) return true;
      return String(p.numero) === t.replace(/^#/, "") || (p.cliente_nome || "").toLowerCase().includes(t)
        || (dig.length >= 4 && (p.cliente_telefone || "").includes(dig)) || (p.id_externo || "").toLowerCase() === t;
    });
    const validos = vis.filter((p) => p.status !== "cancelado" && p.status !== "aguardando_pagamento");
    const soma = validos.reduce((s, p) => s + num(p.total), 0);
    $("#hResumo").innerHTML = `<div class="kpis" style="margin-bottom:.8rem">
      <div class="kpi"><span>Pedidos</span><b>${vis.length}</b>${vis.length >= 2000 ? `<small>mostrando os 2000 mais recentes</small>` : ""}</div>
      <div class="kpi"><span>Vendido (sem cancelados)</span><b>${brl(soma)}</b></div>
      <div class="kpi"><span>Ticket médio</span><b>${validos.length ? brl(soma / validos.length) : "—"}</b></div>
      <div class="kpi"><span>Cancelados</span><b>${vis.filter((p) => p.status === "cancelado").length}</b></div></div>`;
    $("#hLista").innerHTML = vis.length ? `<table class="t"><tr><th>#</th><th>Data</th><th>Cliente</th><th>Tipo</th><th>Situação</th><th class="num">Total</th><th></th></tr>${vis.map((p) => `
      <tr class="clicavel" data-ver="${p.id}"><td><b>#${p.numero}</b></td><td style="white-space:nowrap">${dataBR(p.criado_em)} ${hora(p.criado_em)}</td>
        <td>${esc(p.cliente_nome)}${p.cliente_telefone ? `<br><small class="muted">${esc(foneBonito(p.cliente_telefone))}</small>` : ""}</td>
        <td>${rotuloTipo(p)} ${seloCanal(p)}</td>
        <td><span class="badge ${p.status === "cancelado" ? "perigo" : p.status === "entregue" ? "ok" : "alerta"}">${esc(NOMES_STATUS[p.status] || p.status)}</span></td>
        <td class="num">${brl(p.total)}</td>
        <td class="num" style="white-space:nowrap"><button class="btn sec peq" data-imp="${p.id}" title="Imprimir de novo">🖨</button>${podeEditar(p) ? ` <button class="btn sec peq" data-hed="${p.id}" title="Editar">✏️</button>` : ""}</td></tr>`).join("")}</table>`
      : `<p class="vazio">Nenhum pedido nesse filtro.</p>`;
    C().querySelectorAll("[data-ver]").forEach((tr) => tr.onclick = (e) => { if (!e.target.closest("button")) verHistoricoPedido(lista.find((p) => p.id === tr.dataset.ver)); });
    C().querySelectorAll("[data-imp]").forEach((b) => b.onclick = () => imprimir(lista.find((p) => p.id === b.dataset.imp)));
    C().querySelectorAll("[data-hed]").forEach((b) => b.onclick = () => editarPedido(lista.find((p) => p.id === b.dataset.hed)));
  };
  const carregar = async () => {
    $("#hLista").innerHTML = `<p class="muted">Carregando…</p>`;
    const [de, ate] = intervaloHistorico();
    let q = sb.from("pedidos").select("*").gte("criado_em", de.toISOString()).order("criado_em", { ascending: false }).limit(2000);
    if (ate) q = q.lt("criado_em", ate.toISOString());
    const { data, error } = await q;
    if (aba !== "historico") return;
    if (error) return $("#hLista").innerHTML = `<p class="erro">Não carregou: ${esc(error.message)}</p>`;
    lista = data || []; desenhar();
  };
  $("#hPer").onchange = (e) => { f.periodo = e.target.value; $("#hDatas").classList.toggle("oculto", f.periodo !== "custom"); carregar(); };
  $("#hDe").onchange = (e) => { f.de = e.target.value; carregar(); };
  $("#hAte").onchange = (e) => { f.ate = e.target.value; carregar(); };
  $("#hSt").onchange = (e) => { f.status = e.target.value; desenhar(); };
  $("#hCanal").onchange = (e) => { f.canal = e.target.value; desenhar(); };
  let tBusca; $("#hBusca").oninput = (e) => { clearTimeout(tBusca); tBusca = setTimeout(() => { f.busca = e.target.value; desenhar(); }, 200); };
  carregar();
}

const NOMES_EVENTO = { criado: "Pedido feito", aguardando_pagamento: "Aguardando pagamento online", novo: "Pagamento confirmado — chegou no quadro",
  preparo: "Aceito — em preparo", pronto: "Pronto", saiu: "Saiu para entrega", entregue: "Entregue", cancelado: "Cancelado" };
async function verHistoricoPedido(p) {
  if (!p) return;
  const m = abrirModal(`<h2 style="margin-top:0">Pedido #${p.numero} ${seloCanal(p)}</h2>
    <p class="muted" style="margin-top:-.3rem">${dataBR(p.criado_em)} às ${hora(p.criado_em)} · ${esc(NOMES_STATUS[p.status] || p.status)}</p>
    <div class="grade2" style="align-items:start">
      <div><h3 style="margin:.2rem 0">Linha do tempo</h3><ul class="linha-tempo" id="hvTempo"><li class="cinza">Carregando…</li></ul></div>
      <div><h3 style="margin:.2rem 0">Pedido</h3><div class="pre-pedido">${esc(textoPedido(p, loja))}</div></div>
    </div>
    <div style="display:flex;gap:.5rem;flex-wrap:wrap;margin-top:1rem">
      <button class="btn" id="hvImp">🖨 Imprimir de novo</button>
      ${podeEditar(p) ? `<button class="btn sec" id="hvEd">✏️ Editar pedido</button>` : ""}
      ${p.pagamento === "pix_entrega" && p.pagamento_status !== "pago" && p.status !== "cancelado" ? `<button class="btn sec" id="hvPix">💠 QR Pix</button>` : ""}
      ${p.cliente_telefone ? `<a class="btn sec" target="_blank" rel="noopener" href="https://wa.me/${foneWhats(p.cliente_telefone)}">💬 WhatsApp do cliente</a>` : ""}
    </div>`, 820);
  $("#hvImp", m).onclick = () => imprimir(p);
  $("#hvEd", m)?.addEventListener("click", () => { m.remove(); editarPedido(p); });
  $("#hvPix", m)?.addEventListener("click", () => mostrarPix(p));
  const [ev, msgs, ent] = await Promise.all([
    sb.from("pedido_eventos").select("status,em").eq("pedido_id", p.id).order("em"),
    sb.from("mensagens_whatsapp").select("status,ok,erro,criado_em").eq("pedido_id", p.id).order("criado_em"),
    p.entregador_id ? sb.from("entregadores").select("nome").eq("id", p.entregador_id).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  const itens = [];
  if (ev.error || !(ev.data || []).length) itens.push({ em: p.criado_em, t: "Pedido feito" });
  for (const e of ev.data || []) {
    let t = NOMES_EVENTO[e.status] || e.status;
    if (e.status === "saiu" && ent.data?.nome) t += ` com ${ent.data.nome}`;
    if (e.status === "entregue" && p.entregue_com_codigo) t += " (confirmado com o código 🔐)";
    if (e.status === "cancelado" && p.motivo_cancelamento) t += ` — ${p.motivo_cancelamento}`;
    itens.push({ em: e.em, t });
  }
  for (const x of msgs.data || []) itens.push({ em: x.criado_em, t: `💬 WhatsApp "${MSG_WHATS_ROTULO[x.status] || x.status}" ${x.ok ? "enviado" : x.ok === false ? "não enviado" : "enviando"}`, sub: x.ok === false ? x.erro : "", cinza: true });
  itens.sort((a, b) => a.em.localeCompare(b.em));
  const tempo = $("#hvTempo", m); if (!tempo) return;
  const ini = new Date(itens[0]?.em || p.criado_em);
  tempo.innerHTML = itens.map((x) => { const min = Math.round((new Date(x.em) - ini) / 60000);
    return `<li class="${x.cinza ? "cinza" : ""}"><b>${esc(x.t)}</b><small>${dataBR(x.em) !== dataBR(p.criado_em) ? dataBR(x.em) + " " : ""}${hora(x.em)}${min > 0 ? ` · ${min} min depois` : ""}${x.sub ? " · " + esc(x.sub) : ""}</small></li>`; }).join("");
}

// ======================================================================
// Loja
// ======================================================================
function telaLoja() {
  const l = loja;
  const ck = (c, t) => `<label class="check"><input type="checkbox" data-c="${c}" ${l[c] ? "checked" : ""}>${t}</label>`;
  const tx = (c, t, extra = "") => `<div><label class="rot">${t}</label><input class="campo" data-c="${c}" value="${esc(l[c] ?? "")}" ${extra}></div>`;
  const linkCardapio = enderecoSite();
  C().innerHTML = `<div class="topo-pag">${botaoMenu()}<h1>Loja</h1></div>
    <div class="caixa"><h2>Link do cardápio</h2>
      <div style="display:flex;gap:.5rem"><input class="campo" readonly value="${esc(linkCardapio)}" id="lkC"><button class="btn sec" id="copLk">Copiar</button></div>
      <p class="muted" style="margin-bottom:0">Coloque na bio do Instagram, no perfil e na mensagem automática do WhatsApp Business.</p></div>
    <div class="caixa"><h2>Visual</h2>
      <div class="grade2">
        <div><label class="rot">Logo (quadrado)</label><div style="display:flex;gap:.7rem;align-items:center"><div id="prevLogo" style="width:64px;height:64px;border-radius:50%;background:#f4f4f5 center/cover;${imgCss(l.logo_url)}"></div><input class="campo" type="file" accept="image/*" id="upLogo"></div></div>
        <div><label class="rot">Capa (foto larga, ex.: 1200×400)</label><div style="display:flex;gap:.7rem;align-items:center"><div id="prevCapa" style="width:120px;height:44px;border-radius:8px;background:#f4f4f5 center/cover;${imgCss(l.capa_url)}"></div><input class="campo" type="file" accept="image/*" id="upCapa"></div></div>
      </div>
      <div class="grade2"><div><label class="rot">Cor principal</label><input data-c="cor" type="color" value="${esc(l.cor)}" style="height:42px;width:100%;border:1px solid var(--linha);border-radius:10px"></div>${tx("descricao", "Frase curta (aparece abaixo do nome)")}</div>
    </div>
    <div class="caixa"><h2>Logo na impressão</h2>
      <p class="muted" style="margin-top:0">A impressora térmica só imprime preto. Aqui a logo vira preto e branco pontilhado — ajuste até ficar nítida.</p>
      <div class="logo-imp">
        <div class="papel-prev"><img id="liPrev" ${l.logo_impressao_url ? `src="${esc(l.logo_impressao_url)}"` : ""} alt=""><span id="liVazio" class="muted ${l.logo_impressao_url ? "oculto" : ""}">sem logo na impressão</span></div>
        <div style="flex:1;min-width:220px">
          <label class="rot">Mais clara ⟷ Mais escura</label><input type="range" id="liAjuste" min="-60" max="60" value="0" style="width:100%">
          <div style="display:flex;gap:.5rem;flex-wrap:wrap;margin-top:.6rem">
            <label class="btn sec" style="cursor:pointer">📁 Escolher imagem<input type="file" id="liArq" accept="image/*" hidden></label>
            <button class="btn sec" id="liGerar">🔄 Gerar da logo</button><button class="btn" id="liSalvar" disabled>Salvar logo da impressão</button>
            ${l.logo_impressao_url ? `<button class="btn perigo" id="liTirar">Não imprimir logo</button>` : ""}</div>
          <p class="muted" style="font-size:.85rem">Bematech MP-4200 TH: use papel 80 mm (botão 🖨 na tela de Pedidos).</p></div>
      </div></div>
    <div class="caixa"><h2>Dados da loja</h2>
      <div class="grade2">${tx("nome", "Nome")}${tx("whatsapp", "WhatsApp que recebe pedidos (55 + DDD + número)", 'inputmode="numeric" placeholder="5543999999999"')}</div>
      ${tx("endereco", "Endereço (aparece para retirada)")}
      ${tx("mensagem_fechada", "Mensagem quando a loja estiver fechada")}
    </div>
    <div class="caixa"><h2>Entrega e retirada</h2>
      <div style="display:flex;gap:1.5rem">${ck("aceita_entrega", "Faz entrega")}${ck("aceita_retirada", "Aceita retirada no local")}</div>
      <div class="grade4">${tx("taxa_entrega", "Taxa fixa (R$)", 'type="number" min="0" step="0.01"')}${tx("pedido_minimo", "Pedido mínimo (R$)", 'type="number" min="0" step="0.01"')}${tx("tempo_entrega", "Tempo de entrega")}${tx("tempo_retirada", "Tempo de retirada")}</div>
      <p class="muted" style="margin-bottom:0">A taxa fixa só vale para bairro sem km e sem taxa própria (ou se não houver bairros). Faixas de km e bairros ficam em "Entrega e horários". O tempo também pode ser mudado direto na tela de Pedidos.</p>
    </div>
    <div class="caixa"><h2>📅 Pedido agendado</h2>
      ${ck("aceita_agendamento", "Aceitar pedidos agendados (ex.: pedir à noite para receber no almoço)")}
      <div class="grade2">${tx("agendar_dias", "Até quantos dias antes dá para agendar", 'type="number" min="0" max="14"')}<div></div></div>
      <p class="muted" style="margin-bottom:0">O cliente só escolhe horários dentro do seu horário de funcionamento. Pedido agendado chega na hora em que é feito, com o selo 📅 no card.</p>
    </div>
    <div class="caixa"><h2>⭐ Avaliação no Google</h2>
      ${tx("link_avaliacao_google", "Link para avaliar a loja no Google", 'placeholder="https://g.page/r/…/review"')}
      <p class="muted" style="margin-bottom:0">Quando o cliente dá nota 5 no pedido, aparece um botão convidando a avaliar a loja no Google. Para achar o link: Google Meu Negócio → Pedir avaliações → copiar link.</p>
    </div>
    <div class="caixa"><h2>Pagamento</h2>
      ${ck("aceita_cartao_entrega", "💳 Cartão na maquininha")}
      ${ck("aceita_pix_entrega", "💠 Pix — a loja envia a chave e o valor pelo WhatsApp")}
      ${ck("aceita_dinheiro", "💵 Dinheiro")}
      <div class="grade2">${tx("chave_pix", "Chave Pix da loja")}${tx("nome_pix", "Nome do titular do Pix")}</div>
      <details style="margin-top:.9rem"><summary class="muted" style="cursor:pointer">Pagamento online (precisa do Mercado Pago configurado)</summary>
        ${ck("aceita_pix_online", "Pix online (confirma sozinho)")}${ck("aceita_cartao_online", "Cartão online")}</details>
    </div>
    <div class="erro" id="sErro"></div>
    <button class="btn" id="sSalvar" style="padding:.8rem 1.4rem">Salvar configurações</button>`;
  $("#copLk").onclick = async () => { try { await navigator.clipboard.writeText($("#lkC").value); $("#copLk").textContent = "Copiado ✓"; } catch { $("#lkC").select(); } };
  const subir = (inp, prev, campo, pasta) => $(inp).onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    $(prev).style.backgroundImage = `url(${URL.createObjectURL(f)})`;
    try { const url = await enviarFoto(f, pasta); const { error } = await sb.from("loja").update({ [campo]: url }).eq("id", 1); if (error) throw error; await carregarLoja();
      if (campo === "logo_url") { fonteLogo = URL.createObjectURL(f); try { await salvarLogoTermica(await gerarLogoTermica(fonteLogo)); telaLoja(); } catch {} } }
    catch (err) { aviso("Erro ao enviar a imagem: " + (err.message || err), "erro"); return; }
    aviso("Imagem atualizada", "ok");
  };
  subir("#upLogo", "#prevLogo", "logo_url", "loja"); subir("#upCapa", "#prevCapa", "capa_url", "loja");
  let liBlob = null;
  const gerarPrev = async () => {
    const fonte = fonteLogo || loja.logo_url;
    if (!fonte) return aviso("Escolha a imagem da logo (botão 📁 Escolher imagem).", "erro");
    try {
      try { liBlob = await gerarLogoTermica(fonte, Number($("#liAjuste").value)); }
      catch { throw new Error("Não consegui abrir essa logo. Use o botão 📁 Escolher imagem e selecione o arquivo da logo."); } $("#liPrev").src = URL.createObjectURL(liBlob); $("#liVazio").classList.add("oculto"); $("#liSalvar").disabled = false; }
    catch (e) { aviso(e.message, "erro"); }
  };
  $("#liGerar").onclick = gerarPrev;
  $("#liArq").onchange = (e) => { const f = e.target.files[0]; if (!f) return; fonteLogo = URL.createObjectURL(f); gerarPrev(); };
  $("#liAjuste").onchange = gerarPrev;
  $("#liSalvar").onclick = async () => {
    if (!liBlob) return;
    $("#liSalvar").disabled = true;
    try { await salvarLogoTermica(liBlob); aviso("Logo da impressão salva", "ok"); telaLoja(); } catch (e) { aviso("Erro: " + e.message, "erro"); $("#liSalvar").disabled = false; }
  };
  $("#liTirar")?.addEventListener("click", async () => { await sb.from("loja").update({ logo_impressao_url: null }).eq("id", 1); await carregarLoja(); telaLoja(); aviso("A logo não sai mais na impressão", "ok"); });

  $("#sSalvar").onclick = async () => {
    const dados = {};
    C().querySelectorAll("[data-c]").forEach((i) => { dados[i.dataset.c] = i.type === "checkbox" ? i.checked : i.type === "number" ? Number(i.value) || 0 : i.value.trim(); });
    // WhatsApp da loja: aceita com ou sem o 55; tem que ser DDD + 8 ou 9 dígitos (um dígito a mais manda os pedidos para outra pessoa)
    {
      let w = String(dados.whatsapp).replace(/\D/g, "");
      if (w && !w.startsWith("55")) w = "55" + w;
      if (w && !/^55[1-9][1-9](9\d{8}|[2-8]\d{7})$/.test(w))
        return $("#sErro").textContent = `O WhatsApp da loja está com número errado (${w.length - 2} dígitos depois do 55). Digite DDD + número, ex.: (43) 99999-9999.`;
      dados.whatsapp = w;
    }
    if (dados.link_avaliacao_google && !/^https:\/\//.test(dados.link_avaliacao_google)) return $("#sErro").textContent = "O link do Google precisa começar com https://";
    dados.link_avaliacao_google = dados.link_avaliacao_google || null;
    if (!dados.aceita_entrega && !dados.aceita_retirada) return $("#sErro").textContent = "Ative entrega ou retirada.";
    if (dados.aceita_pix_entrega && !dados.chave_pix) return $("#sErro").textContent = "Informe a chave Pix da loja.";
    if (!["aceita_pix_online", "aceita_cartao_online", "aceita_dinheiro", "aceita_cartao_entrega", "aceita_pix_entrega"].some((k) => dados[k])) return $("#sErro").textContent = "Ative ao menos uma forma de pagamento.";
    const { error } = await sb.from("loja").update(dados).eq("id", 1);
    if (error) return $("#sErro").textContent = error.message;
    $("#sErro").textContent = "";
    await carregarLoja();
    $("#sSalvar").textContent = "Salvo ✓"; setTimeout(() => $("#sSalvar") && ($("#sSalvar").textContent = "Salvar configurações"), 1500);
  };
}

window.addEventListener("hashchange", () => { const n = location.hash.slice(1); if (n && n !== aba) irPara(n); });
iniciar();
