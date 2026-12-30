import { RESOURCE_MIME_TYPE, registerAppResource } from "@modelcontextprotocol/ext-apps/server";
import { ResourceTemplate, type McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { CAMINHO_MCP, type CaminhoConector } from "./auth";
import { sha256Hex } from "./comum";
import { HTML_TELA } from "./tela-html.generated";

// ════════════════════════════════════════════════════════════════════════
// A TELA do Engine dentro do Claude (MCP Apps): um único HTML autocontido
// (SDK do App embutido — nada de CDN) que desenha painel, quadro do pipeline,
// lead, fila, compositor etc. conforme a ferramenta que o abriu.
//
// URI com hash do conteúdo: cada deploy com tela nova muda a URI e o Claude
// não reaproveita HTML velho em cache. Um template aceita hashes antigos
// (lista de ferramentas em cache durante um deploy) e serve a tela atual.
// ════════════════════════════════════════════════════════════════════════

const PREFIXO_URI = "ui://bausa-engine/easy-";
export const URI_TELA = `${PREFIXO_URI}${sha256Hex(HTML_TELA).slice(0, 12)}.html`;

/** `_meta` de ferramenta que abre a tela (modelo e tela podem chamar). */
export const META_TELA = { ui: { resourceUri: URI_TELA } };

/** `_meta` de ferramenta que SÓ a tela pode chamar — o Claude não a mostra ao modelo. */
export const META_SO_TELA = { ui: { resourceUri: URI_TELA, visibility: ["app" as const] } };

/** Origem dedicada da tela no Claude: hash da URL do servidor MCP (formato do host). */
export function dominioTelaClaude(origem: string, caminho: CaminhoConector = CAMINHO_MCP): string {
  return `${sha256Hex(`${origem}${caminho}`).slice(0, 32)}.claudemcpcontent.com`;
}

function conteudoTela(uri: string, origem: string, caminho: CaminhoConector) {
  return {
    contents: [
      {
        uri,
        mimeType: RESOURCE_MIME_TYPE,
        text: HTML_TELA,
        _meta: {
          ui: {
            domain: dominioTelaClaude(origem, caminho),
            prefersBorder: true,
            // A tela não busca nada na rede: tudo passa pela ponte do Claude.
            csp: { connectDomains: [], resourceDomains: [] },
          },
        },
      },
    ],
  };
}

export function registrarTela(server: McpServer, origem: string, caminho: CaminhoConector = CAMINHO_MCP): void {
  const descricao = "Telas do BAUSA Engine (Easy Control) dentro do Claude.";
  registerAppResource(server, "Easy Control", URI_TELA, { description: descricao, mimeType: RESOURCE_MIME_TYPE }, () =>
    conteudoTela(URI_TELA, origem, caminho),
  );
  server.registerResource(
    "Easy Control (versões anteriores)",
    new ResourceTemplate(`${PREFIXO_URI}{versao}`, { list: undefined }),
    { description: descricao, mimeType: RESOURCE_MIME_TYPE },
    (uri) => conteudoTela(uri.href, origem, caminho),
  );
}
