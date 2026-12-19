import { describe, expect, it } from "vitest";

import { statusPresencaDoDeal } from "./confirmacao-presenca-shared";

const REUNIAO = "2026-12-21T13:00:00.000Z";

describe("statusPresencaDoDeal", () => {
  it("vale para o mesmo evento no mesmo horário", () => {
    expect(
      statusPresencaDoDeal({
        reuniao_confirmacao: "confirmada",
        reuniao_confirmacao_evento: `evt1@${REUNIAO}`,
        google_calendar_event_id: "evt1",
        reuniao_data: "2026-12-21T10:00:00-03:00",
      }),
    ).toBe("confirmada");
  });

  it("não vale se o deal aponta para outro evento (remarcou)", () => {
    expect(
      statusPresencaDoDeal({
        reuniao_confirmacao: "remarcada",
        reuniao_confirmacao_evento: `evt1@${REUNIAO}`,
        google_calendar_event_id: "evt2",
        reuniao_data: REUNIAO,
      }),
    ).toBeNull();
  });

  it("não vale se o mesmo evento foi arrastado para outro horário", () => {
    expect(
      statusPresencaDoDeal({
        reuniao_confirmacao: "confirmada",
        reuniao_confirmacao_evento: `evt1@${REUNIAO}`,
        google_calendar_event_id: "evt1",
        reuniao_data: "2026-12-22T18:00:00.000Z",
      }),
    ).toBeNull();
  });

  it("sem evento no Calendar, compara só o horário", () => {
    const base = { reuniao_confirmacao: "pendente", reuniao_confirmacao_evento: `inicio:${REUNIAO}`, google_calendar_event_id: null };
    expect(statusPresencaDoDeal({ ...base, reuniao_data: REUNIAO })).toBe("pendente");
    expect(statusPresencaDoDeal({ ...base, reuniao_data: "2026-12-22T13:00:00.000Z" })).toBeNull();
  });

  it("status desconhecido, chave sem horário ou deal sem data não mostram nada", () => {
    const base = { google_calendar_event_id: "evt1", reuniao_data: REUNIAO };
    expect(statusPresencaDoDeal({ ...base, reuniao_confirmacao: "talvez", reuniao_confirmacao_evento: `evt1@${REUNIAO}` })).toBeNull();
    expect(statusPresencaDoDeal({ ...base, reuniao_confirmacao: "confirmada", reuniao_confirmacao_evento: "evt1" })).toBeNull();
    expect(
      statusPresencaDoDeal({ ...base, reuniao_data: null, reuniao_confirmacao: "confirmada", reuniao_confirmacao_evento: `evt1@${REUNIAO}` }),
    ).toBeNull();
  });
});
