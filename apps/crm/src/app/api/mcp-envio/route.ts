import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";

import { autenticarMcp, CAMINHO_MCP_ENVIO } from "@/lib/mcp/auth";
import { criarServidorEnvio } from "@/lib/mcp/envio";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Conector de ENVIO do Claude (/easy-whatsapp e /easy-email): mesmo transporte sem sessão e
 * mesma autenticação do /api/mcp, com outro servidor — só as ferramentas de
 * lib/mcp/envio.ts. Separado para a pessoa ligar um sem o outro.
 */
export async function POST(req: Request): Promise<Response> {
  const origem = new URL(req.url).origin;
  try {
    const auth = await autenticarMcp(req, origem, CAMINHO_MCP_ENVIO);
    if (!auth.ok) return auth.resposta;

    const server = criarServidorEnvio(auth.contexto, origem);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    return await transport.handleRequest(req);
  } catch (e) {
    console.error({ level: "error", action: "mcp_envio_requisicao", message: e instanceof Error ? e.message : String(e) });
    return Response.json(
      { jsonrpc: "2.0", error: { code: -32603, message: "Erro interno do conector." }, id: null },
      { status: 500 },
    );
  }
}

/** Sem sessão = sem stream de notificações (GET) nem encerramento (DELETE). */
function metodoNaoPermitido(): Response {
  return Response.json(
    { jsonrpc: "2.0", error: { code: -32000, message: "Método não permitido." }, id: null },
    { status: 405, headers: { Allow: "POST" } },
  );
}

export const GET = metodoNaoPermitido;
export const DELETE = metodoNaoPermitido;
