import { createHash } from "node:crypto";

import { mergeDealStageConfig, parseEtapasDealConfig, parseEtapasDealRegras } from "@/lib/etapas-deal";

import { type ContextoMcp } from "./auth";

// ════════════════════════════════════════════════════════════════════════
// Peças comuns das ferramentas do conector do Claude.
// ════════════════════════════════════════════════════════════════════════

/** Contexto das ferramentas: o do token (auth.ts) + a origem do Engine (links "abrir no Engine"). */
export interface ContextoServidor extends ContextoMcp {
  origem: string;
}

export type ResultadoFerramenta = {
  content: { type: "text"; text: string }[];
  isError?: boolean;
  _meta?: Record<string, unknown>;
};

/** Chaves do `_meta` do resultado: qual ferramenta abriu a tela e a origem do Engine. */
export const META_FERRAMENTA = "bausa/ferramenta";
export const META_ORIGEM = "bausa/origem";

/** Anotação de toda ferramenta de leitura (o modelo e a tela podem chamar). */
export const ANOTACAO_LEITURA = { readOnlyHint: true, openWorldHint: false } as const;

export const ok = (dados: unknown): ResultadoFerramenta => ({
  content: [{ type: "text", text: JSON.stringify(dados, null, 2) }],
});

export const falha = (mensagem: string): ResultadoFerramenta => ({
  content: [{ type: "text", text: mensagem }],
  isError: true,
});

export const MS_DIA = 86_400_000;

/** Roda a ferramenta com log estruturado (sem argumentos: podem conter nome/e-mail). */
export async function executar(
  ctx: ContextoServidor,
  ferramenta: string,
  fn: () => Promise<ResultadoFerramenta>,
): Promise<ResultadoFerramenta> {
  const inicio = Date.now();
  try {
    const r = await fn();
    console.log({
      level: r.isError ? "warn" : "info",
      action: "mcp_ferramenta",
      ferramenta,
      usuarioId: ctx.usuarioId,
      clientId: ctx.clientId,
      ms: Date.now() - inicio,
      erro: Boolean(r.isError),
    });
    return { ...r, _meta: { ...(r._meta ?? {}), [META_FERRAMENTA]: ferramenta, [META_ORIGEM]: ctx.origem } };
  } catch (e) {
    console.error({
      level: "error",
      action: "mcp_ferramenta",
      ferramenta,
      usuarioId: ctx.usuarioId,
      clientId: ctx.clientId,
      message: e instanceof Error ? e.message : String(e),
    });
    return falha("Erro inesperado ao consultar o Engine. Tente de novo.");
  }
}

/** sha256 em hex (hash de conteúdo/URL — nunca de segredo). */
export const sha256Hex = (texto: string): string => createHash("sha256").update(texto).digest("hex");

/** Config das colunas do pipeline (nome/ordem/ganho que o CEO definiu). */
export async function carregarConfigEtapas(ctx: ContextoMcp) {
  const { data, error } = await ctx.supabase
    .from("configuracoes_sistema")
    .select("chave, valor")
    .in("chave", ["etapas_deal_config", "etapas_deal_regras"]);
  if (error) throw new Error(`config de etapas: ${error.message}`);
  const porChave = new Map(((data ?? []) as { chave: string; valor: unknown }[]).map((r) => [r.chave, r.valor]));
  return mergeDealStageConfig(
    parseEtapasDealConfig(porChave.get("etapas_deal_config")),
    parseEtapasDealRegras(porChave.get("etapas_deal_regras")),
  );
}

/** Mascara contato para exibir/logar (…1234, a***@dominio). */
export function mascararContato(valor: string | null | undefined): string | null {
  if (!valor) return null;
  const v = valor.trim();
  const arroba = v.indexOf("@");
  if (arroba > 0) return `${v[0]}***${v.slice(arroba)}`;
  const digitos = v.replace(/\D/g, "");
  return digitos.length <= 4 ? "****" : `…${digitos.slice(-4)}`;
}
