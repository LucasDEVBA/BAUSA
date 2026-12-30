import { CAMINHO_MCP_ENVIO, metadadosRecursoProtegido } from "@/lib/mcp/auth";

export const dynamic = "force-dynamic";

/** Metadados OAuth (RFC 9728) do conector de envio — `resource` tem de ser a URL exata dele. */
export function GET(req: Request): Response {
  return Response.json(metadadosRecursoProtegido(new URL(req.url).origin, CAMINHO_MCP_ENVIO), {
    headers: { "Cache-Control": "public, max-age=300" },
  });
}
