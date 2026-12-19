import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runChecksGeral } from "./observabilidade-checks";

// Banco "vazio": qualquer encadeamento do PostgREST devolve o próprio builder e
// o await resolve sem linhas. Os checks rodam sem rede e cada um devolve o seu
// id (o próprio ou, se quebrar com o dado vazio, o do `seguro`). O que o teste
// prova é ONDE cada id cai, não o veredito de cada check.
const { clienteVazio } = vi.hoisted(() => {
  const resultadoVazio = { data: [], count: 0, error: null };
  const builder: unknown = new Proxy(function builderVazio() {}, {
    get: (_alvo, prop) =>
      prop === "then"
        ? (ok: (v: unknown) => unknown, falha: (e: unknown) => unknown) =>
            Promise.resolve(resultadoVazio).then(ok, falha)
        : builder,
    apply: () => builder,
  });
  // O client em si não pode ser thenable: `await createServerSupabaseClient()`
  // o desembrulharia no resultado vazio.
  const clienteVazio = new Proxy({}, { get: (_alvo, prop) => (prop === "then" ? undefined : builder) });
  return { clienteVazio };
});

vi.mock("./supabase-server", () => ({ createServerSupabaseClient: async () => clienteVazio }));
vi.mock("./zapi-server", () => ({ getZapiConfig: () => null, zapiRequest: vi.fn() }));
vi.mock("./gemini", () => {
  class GeminiNotConfiguredError extends Error {}
  return {
    GeminiNotConfiguredError,
    gerarConteudoGemini: async () => {
      throw new GeminiNotConfiguredError("sem chave no teste");
    },
  };
});

// Integrações externas (Z-API, Supabase, Gemini, Cloud Functions pingadas,
// token do Instagram). Ordem = ordem da tela.
const CONEXOES = [
  "zapi_conexao",
  "supabase",
  "cf_send_whatsapp_url",
  "cf_send_messages_url",
  "cf_calendar_create_event_url",
  "cf_calendar_lead_events_url",
  "cf_retry_qualification_url",
  "cf_send_remarketing_url",
  "cf_remarketing_unsubscribe_url",
  "gemini",
  "instagram_token",
];

// Rotinas do negócio (entrada, filas, sync, jobs, cobrança, Meta, relatórios).
const FLUXOS = [
  "entrada_zero",
  "aprovacao_pendente_antiga",
  "calendar_watch_expirando",
  "sheets_sync_pendente",
  "runs_presos",
  "scheduler_jobs",
  "chatbot_erro",
  "remarketing_presa",
  "regua_cobranca",
  "billing_tick_atrasado",
  "experiencia_nps",
  "meta_frescor",
  "meta_capi_frescor",
  "ads_cpl_alvo",
  "transcricao_faltante",
  "weekly_report_atrasado",
  "calendar",
  "reuniao_sem_deal",
];

describe("runChecksGeral — seções da aba Geral do /observabilidade", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("rede bloqueada no teste");
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("should place each check in its section by id, in screen order", async () => {
    const geral = await runChecksGeral();

    expect(geral.conexoes.map((c) => c.id), "check novo? decida a seção e a posição aqui").toEqual(CONEXOES);
    expect(geral.fluxos.map((c) => c.id), "check novo? decida a seção e a posição aqui").toEqual(FLUXOS);
  });

  it("should run every check exactly once across both sections", async () => {
    const geral = await runChecksGeral();
    const ids = [...geral.conexoes, ...geral.fluxos].map((c) => c.id);

    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(CONEXOES.length + FLUXOS.length);
  });
});
