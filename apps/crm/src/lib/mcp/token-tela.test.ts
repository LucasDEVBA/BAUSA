import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { emitirTokenTela, validarTokenTela, VALIDADE_TOKEN_TELA_MS } from "./token-tela";

const AGORA = Date.parse("2026-12-17T12:00:00Z");

describe("token da tela do conector", () => {
  beforeEach(() => vi.stubEnv("SUPABASE_SERVICE_KEY", "chave-de-teste-nao-real"));
  afterEach(() => vi.unstubAllEnvs());

  it("should accept a token for the same user and OAuth client within 30 minutes", () => {
    const token = emitirTokenTela("u1", "c1", AGORA);
    expect(validarTokenTela(token, "u1", "c1", AGORA + VALIDADE_TOKEN_TELA_MS - 1)).toEqual({ ok: true });
  });

  it("should reject an expired token", () => {
    const token = emitirTokenTela("u1", "c1", AGORA);
    expect(validarTokenTela(token, "u1", "c1", AGORA + VALIDADE_TOKEN_TELA_MS)).toEqual({ ok: false, motivo: "expirado" });
  });

  it("should reject a token issued to another user or another OAuth client", () => {
    const token = emitirTokenTela("u1", "c1", AGORA);
    expect(validarTokenTela(token, "u2", "c1", AGORA)).toEqual({ ok: false, motivo: "outro_usuario" });
    expect(validarTokenTela(token, "u1", "c2", AGORA)).toEqual({ ok: false, motivo: "outro_usuario" });
  });

  it("should reject a token whose payload was edited", () => {
    const token = emitirTokenTela("u1", "c1", AGORA) ?? "";
    const [corpo, assinatura] = token.split(".");
    const carga = JSON.parse(Buffer.from(corpo, "base64url").toString("utf8")) as Record<string, unknown>;
    const forjado = Buffer.from(JSON.stringify({ ...carga, exp: AGORA + 10 * VALIDADE_TOKEN_TELA_MS })).toString("base64url");
    expect(validarTokenTela(`${forjado}.${assinatura}`, "u1", "c1", AGORA)).toEqual({ ok: false, motivo: "invalido" });
  });

  it("should reject a token signed with another server key", () => {
    const token = emitirTokenTela("u1", "c1", AGORA);
    vi.stubEnv("SUPABASE_SERVICE_KEY", "outra-chave");
    expect(validarTokenTela(token, "u1", "c1", AGORA)).toEqual({ ok: false, motivo: "invalido" });
  });

  it("should reject missing or malformed tokens", () => {
    expect(validarTokenTela(undefined, "u1", "c1", AGORA)).toEqual({ ok: false, motivo: "ausente" });
    expect(validarTokenTela("sem-ponto", "u1", "c1", AGORA)).toEqual({ ok: false, motivo: "invalido" });
    expect(validarTokenTela("a.b.c", "u1", "c1", AGORA)).toEqual({ ok: false, motivo: "invalido" });
  });

  it("should fail closed without the server key", () => {
    vi.stubEnv("SUPABASE_SERVICE_KEY", "");
    expect(emitirTokenTela("u1", "c1", AGORA)).toBeNull();
    expect(validarTokenTela("x.y", "u1", "c1", AGORA)).toEqual({ ok: false, motivo: "invalido" });
  });
});
