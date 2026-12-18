// Gera src/lib/mcp/tela-html.generated.ts: o HTML autocontido da tela do
// Easy Control no Claude (MCP Apps). Uso: `pnpm --filter @bolsa-atleta/engine tela:gerar`.
//
// Sem bundler: o SDK do App vem pronto (app-with-deps.js, sem imports) e o
// seu `export{…}` final vira um global; a tela (mcp-tela/tela.ts) é só
// transpilada (tipos apagados). Tudo inline — o iframe do Claude não busca
// nada na rede. O Vitest (tela.test.ts) falha se o arquivo gerado divergir.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";

const RAIZ_APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SDK_APP = path.join(RAIZ_APP, "node_modules", "@modelcontextprotocol", "ext-apps", "dist", "src", "app-with-deps.js");
const FONTE_TELA = path.join(RAIZ_APP, "mcp-tela", "tela.ts");
const FONTE_ESTILO = path.join(RAIZ_APP, "mcp-tela", "estilo.css");
export const ARQUIVO_GERADO = path.join(RAIZ_APP, "src", "lib", "mcp", "tela-html.generated.ts");
const EXPORTS_NECESSARIOS = ["App", "applyDocumentTheme", "applyHostStyleVariables", "applyHostFonts"];

/** `export{a as B,…}` final do bundle → `globalThis.__BAUSA_APPS__={B:a,…}`. */
function sdkComoGlobal(fonte) {
  const m = fonte.match(/export\s*\{([^}]*)\}\s*;?\s*$/);
  if (!m) throw new Error("app-with-deps.js sem o export final — versão do SDK mudou?");
  const pares = new Map(
    m[1].split(",").map((par) => {
      const [local, nome] = par.trim().split(/\s+as\s+/);
      return [nome ?? local, local];
    }),
  );
  const faltando = EXPORTS_NECESSARIOS.filter((n) => !pares.has(n));
  if (faltando.length) throw new Error(`app-with-deps.js sem: ${faltando.join(", ")}`);
  const global = EXPORTS_NECESSARIOS.map((n) => `${n}:${pares.get(n)}`).join(",");
  return `${fonte.slice(0, m.index)}globalThis.__BAUSA_APPS__={${global}};`;
}

/** Nunca deixar `</script` dentro de um script inline. */
const seguroEmScript = (js) => js.replace(/<\/script/gi, "<\\/script");

export function montarHtmlTela() {
  const sdk = sdkComoGlobal(readFileSync(SDK_APP, "utf8"));
  const tela = ts.transpileModule(readFileSync(FONTE_TELA, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext, removeComments: true },
  }).outputText;
  const estilo = readFileSync(FONTE_ESTILO, "utf8");
  return [
    "<!doctype html>",
    '<html lang="pt-BR">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    "<title>Easy Control</title>",
    `<style>${estilo}</style>`,
    "</head>",
    "<body>",
    '<div id="app" class="app"></div>',
    // Módulos rodam na ordem do documento e não vazam variáveis para o window.
    `<script type="module">${seguroEmScript(sdk)}</script>`,
    `<script type="module">${seguroEmScript(tela)}</script>`,
    "</body>",
    "</html>",
  ].join("\n");
}

export function conteudoArquivoGerado(html) {
  return [
    "// ARQUIVO GERADO por scripts/gerar-tela-mcp.mjs — não edite à mão.",
    "// Fonte: mcp-tela/tela.ts + mcp-tela/estilo.css + SDK @modelcontextprotocol/ext-apps.",
    `export const HTML_TELA: string = ${JSON.stringify(html)};`,
    "",
  ].join("\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const html = montarHtmlTela();
  writeFileSync(ARQUIVO_GERADO, conteudoArquivoGerado(html));
  console.log(`tela gerada: ${(html.length / 1024).toFixed(0)} KB → ${path.relative(RAIZ_APP, ARQUIVO_GERADO)}`);
}
