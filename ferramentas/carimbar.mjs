// Roda na publicação: (1) confere a escrita de todos os programas do site, (2) grava no sw.js a lista de arquivos
// com a impressão digital (sha-256) de cada um e um número de versão único. Uso: node ferramentas/carimbar.mjs <versao>
import { readFileSync, writeFileSync, readdirSync, mkdtempSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

const versao = process.argv[2] || "local", site = process.argv[3] || "site", tmp = mkdtempSync(join(tmpdir(), "conf-"));
let n = 0;
const conferir = (nome, codigo, modulo) => {
  const f = join(tmp, `${n++}.${modulo ? "mjs" : "cjs"}`); writeFileSync(f, codigo);
  try { execFileSync(process.execPath, ["--check", f], { stdio: "pipe" }); }
  catch (e) { console.error(`::error::${nome} está com erro de escrita:\n${e.stderr}`); process.exit(1); }
};
for (const f of readdirSync(site)) {
  if (f.endsWith(".js")) conferir(f, readFileSync(join(site, f), "utf8"), f !== "sw.js");
  if (f.endsWith(".html")) for (const [, at, cod] of readFileSync(join(site, f), "utf8").matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)) if (cod.trim()) conferir(f, cod, /module/.test(at));
}
// todo import entre arquivos do site precisa existir do outro lado
for (const f of readdirSync(site).filter((x) => /\.(js|html)$/.test(x) && x !== "supabase.js")) {
  for (const [, nomes, de] of readFileSync(join(site, f), "utf8").matchAll(/import\s*\{([^}]+)\}\s*from\s*"\.\/([\w.-]+)"/g)) {
    const alvo = readFileSync(join(site, de), "utf8");
    for (const nome of nomes.split(",").map((x) => x.trim().split(/\s+as\s+/)[0]).filter(Boolean))
      if (!new RegExp(`export\\s+(async\\s+)?(const|let|function)\\s+${nome.replace("$", "\\$")}(?![\\w$])|export\\s*\\{[^}]*(?<![\\w$])${nome.replace("$", "\\$")}(?![\\w$])[^}]*\\}`).test(alvo)) { console.error(`::error::${f} importa "${nome}" de ${de}, que não existe lá`); process.exit(1); }
  }
}
const alvo = join(site, "sw.js"); let sw = readFileSync(alvo, "utf8");
const lista = JSON.parse(sw.match(/const PADRAO = (\[[\s\S]*?\]);/)[1].replace(/,\s*\]/, "]"));
const pacote = Object.fromEntries(lista.map((f) => [f, createHash("sha256").update(readFileSync(join(site, f))).digest("hex")]));
if (!sw.includes("const PACOTE = null;")) { console.error("::error::sw.js sem a linha do PACOTE"); process.exit(1); }
sw = sw.replace("const PACOTE = null;", `const PACOTE = ${JSON.stringify(pacote)};`).replace(/const VERSAO = "([^"]+)";/, (_, v) => `const VERSAO = "${v}-${versao}";`);
writeFileSync(alvo, sw);
console.log(`Versão carimbada (${versao}): ${lista.length} arquivos conferidos.`);
