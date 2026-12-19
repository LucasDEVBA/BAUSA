import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";

// ════════════════════════════════════════════════════════════════════════
// Token da TELA — autoriza os botões de ação das telas do Engine no Claude.
//
// A tela pede o token à ferramenta só-da-tela `abrir_sessao_tela`, que o
// devolve SÓ no `_meta` do resultado (hosts não passam `_meta` ao modelo).
// Os botões (ferramentas só-da-tela, visibility ["app"]) exigem esse token.
// Duas travas independentes: o Claude não listar essas ferramentas para o
// modelo E, se alguma superfície listar, o modelo ainda não ver o token.
//
// Amarrado ao usuário E ao client OAuth da conexão, expira em 30 min. Chave
// derivada da SUPABASE_SERVICE_KEY com separação de domínio (sem env nova);
// sem a chave → sem token → botões indisponíveis (fail-closed).
// ════════════════════════════════════════════════════════════════════════

export const VALIDADE_TOKEN_TELA_MS = 30 * 60_000;
/** Chave do `_meta` do resultado de abrir_sessao_tela que leva o token (nunca no texto). */
export const META_TOKEN_TELA = "bausa/tokenTela";
const DOMINIO_CHAVE = "bausa-mcp-tela-v1:";
const VERSAO = 1;

interface CargaToken {
  v: number;
  u: string;
  c: string;
  exp: number;
  n: string;
}

export type ValidacaoTokenTela = { ok: true } | { ok: false; motivo: "ausente" | "invalido" | "expirado" | "outro_usuario" };

function chave(): Buffer | null {
  const segredo = process.env.SUPABASE_SERVICE_KEY;
  if (!segredo) return null;
  return createHash("sha256").update(DOMINIO_CHAVE).update(segredo).digest();
}

const assinar = (corpo: string, k: Buffer): string => createHmac("sha256", k).update(corpo).digest("base64url");

/** Emite o token da tela (null quando a chave do servidor não está configurada). */
export function emitirTokenTela(usuarioId: string, clientId: string, agora = Date.now()): string | null {
  const k = chave();
  if (!k) return null;
  const carga: CargaToken = { v: VERSAO, u: usuarioId, c: clientId, exp: agora + VALIDADE_TOKEN_TELA_MS, n: randomUUID() };
  const corpo = Buffer.from(JSON.stringify(carga), "utf8").toString("base64url");
  return `${corpo}.${assinar(corpo, k)}`;
}

function lerCarga(corpo: string): CargaToken | null {
  try {
    const c = JSON.parse(Buffer.from(corpo, "base64url").toString("utf8")) as Partial<CargaToken>;
    if (c.v !== VERSAO || typeof c.u !== "string" || typeof c.c !== "string" || typeof c.exp !== "number") return null;
    return c as CargaToken;
  } catch {
    return null;
  }
}

export function validarTokenTela(
  token: string | undefined | null,
  usuarioId: string,
  clientId: string,
  agora = Date.now(),
): ValidacaoTokenTela {
  if (!token) return { ok: false, motivo: "ausente" };
  const k = chave();
  const partes = token.split(".");
  if (!k || partes.length !== 2) return { ok: false, motivo: "invalido" };
  const [corpo, assinatura] = partes;
  const esperada = Buffer.from(assinar(corpo, k));
  const recebida = Buffer.from(assinatura);
  if (esperada.length !== recebida.length || !timingSafeEqual(esperada, recebida)) return { ok: false, motivo: "invalido" };
  const carga = lerCarga(corpo);
  if (!carga) return { ok: false, motivo: "invalido" };
  if (carga.u !== usuarioId || carga.c !== clientId) return { ok: false, motivo: "outro_usuario" };
  if (carga.exp <= agora) return { ok: false, motivo: "expirado" };
  return { ok: true };
}
