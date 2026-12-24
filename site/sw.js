// Service worker: faz o cardápio e o painel abrirem na hora, mesmo com a internet ruim ou caída.
// Os arquivos do app são guardados como um pacote só. Uma versão nova só entra quando TODOS os arquivos dela
// chegaram inteiros (a publicação grava aqui a "impressão digital" de cada um). Se algo falhar, a versão atual continua valendo.
// Dados (pedidos, cardápio) nunca ficam guardados aqui: vêm sempre do Supabase.
const VERSAO = "app-v50";
const PACOTE = null; // preenchido sozinho ao publicar (.github/workflows/publicar-site.yml): { "painel.js": "sha256…", … }
const PADRAO = [
  "index.html", "painel.html", "entregador.html", "painel.js", "comum.js", "config.js", "app.js", "supabase.js", "qrcode.js",
  "cliente.webmanifest", "painel.webmanifest", "entregador.webmanifest", "icones/cliente-192.png", "icones/painel-192.png",
];
const ARQUIVOS = PACOTE ? Object.keys(PACOTE) : PADRAO;
const EXTERNOS = "externos-1"; // fontes e mapa (continuam de uma versão para outra)
const raiz = new URL("./", self.location.href);
const endereco = (nome) => new URL(nome, raiz).href;

async function impressaoDigital(resp) {
  const h = await crypto.subtle.digest("SHA-256", await resp.arrayBuffer());
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function baixar(nome) {
  for (let t = 1; ; t++) {
    try {
      // cache: "reload" = direto do servidor; "?v=" foge da cópia velha que a rede do GitHub guarda por alguns minutos
      const r = await fetch(new Request(`${endereco(nome)}?v=${VERSAO}-${t}`, { cache: "reload" }));
      if (!r.ok) throw new Error(`${nome}: ${r.status}`);
      if (PACOTE && (await impressaoDigital(r.clone())) !== PACOTE[nome]) throw new Error(`${nome}: ainda é a versão antiga`);
      return new Response(await r.blob(), { status: 200, headers: { "Content-Type": r.headers.get("Content-Type") || "application/octet-stream" } });
    } catch (e) { if (t >= 4) throw e; await new Promise((ok) => setTimeout(ok, t * 2500)); }
  }
}

self.addEventListener("install", (e) => {
  e.waitUntil((async () => {
    const prontos = await Promise.all(ARQUIVOS.map(async (n) => [n, await baixar(n)]));
    const c = await caches.open(VERSAO);
    await Promise.all(prontos.map(([n, r]) => c.put(endereco(n), r)));
    await self.skipWaiting();
  })().catch(async (err) => { await caches.delete(VERSAO); throw err; }));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSAO && k !== EXTERNOS).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  // API do Supabase: nunca intercepta (pedidos sempre ao vivo)
  if (url.hostname.endsWith("supabase.co")) return;

  // fontes e mapa: usa a cópia salva e atualiza por trás
  if (["fonts.googleapis.com", "fonts.gstatic.com", "unpkg.com", "cdn.jsdelivr.net"].includes(url.hostname)) {
    e.respondWith(caches.open(EXTERNOS).then(async (c) => {
      const salvo = await c.match(req);
      const novo = fetch(req).then((r) => { if (r.ok || r.type === "opaque") c.put(req, r.clone()).catch(() => {}); return r; });
      if (salvo) { novo.catch(() => {}); return salvo; }
      return novo;
    }));
    return;
  }

  if (url.origin !== raiz.origin || !url.pathname.startsWith(raiz.pathname)) return;
  let nome = decodeURIComponent(url.pathname.slice(raiz.pathname.length)) || "index.html";
  if (url.searchParams.has("semcache")) return; // botão "Reparar"
  if (!ARQUIVOS.includes(nome)) return; // o resto do site vai direto para a internet
  e.respondWith(caches.open(VERSAO).then((c) => c.match(endereco(nome))).then((x) => x || fetch(req)));
});
