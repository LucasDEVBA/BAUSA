import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

// Gerador da tela (script .mjs, roda fora do Next): o teste compara a saída dele com o arquivo versionado.
import { ARQUIVO_GERADO, conteudoArquivoGerado, montarHtmlTela } from "../../../scripts/gerar-tela-mcp.mjs";

import { HTML_TELA } from "./tela-html.generated";

describe("tela do Engine no Claude (MCP Apps)", () => {
  it("should be regenerated after any change to mcp-tela/ (run: pnpm tela:gerar)", () => {
    const esperado = conteudoArquivoGerado(montarHtmlTela());
    expect(readFileSync(ARQUIVO_GERADO, "utf8") === esperado, "tela-html.generated.ts desatualizado: rode `pnpm --filter @bolsa-atleta/engine tela:gerar`").toBe(true);
  });

  it("should be self-contained: no external script, stylesheet, image or network call", () => {
    expect(HTML_TELA).not.toMatch(/<script[^>]+src=/i);
    expect(HTML_TELA).not.toMatch(/<link[^>]+rel=["']?stylesheet/i);
    expect(HTML_TELA).not.toMatch(/<img[^>]+src=["']?https?:/i);
    expect(HTML_TELA).not.toMatch(/@import\s+url/i);
    // A tela fala com o Engine só pela ponte do App (callServerTool), nunca por fetch.
    expect(HTML_TELA).toContain("globalThis.__BAUSA_APPS__=");
  });
});
