import { describe, expect, it } from "vitest";

import { classificarConversa, type AvisoEntrega, type MensagemConversa } from "./situacao-mensagem";

const hora = (h: number) => `2026-12-30T${String(h).padStart(2, "0")}:00:00Z`;
const equipe = (messageId: string, h: number, numero = "A"): MensagemConversa => ({ messageId, numero, daEquipe: true, em: hora(h) });
const familia = (h: number, numero = "A"): MensagemConversa => ({ messageId: `f${h}`, numero, daEquipe: false, em: hora(h) });
const avisos = (...linhas: [string, number, number | null][]) =>
  new Map<string, AvisoEntrega>(linhas.map(([id, entregue, lida]) => [id, { entregueEm: hora(entregue), lidaEm: lida === null ? null : hora(lida) }]));
const LIGADOS = { desde: hora(1), ate: null };
const DESLIGADOS = { desde: null, ate: null };

describe("situação de cada mensagem da equipe", () => {
  it("should follow the notices: not yet, delivered, read", () => {
    const { situacoes, ultimoEnvio } = classificarConversa(
      [equipe("lida", 2), equipe("entregue", 3), equipe("nada", 4)],
      avisos(["lida", 2, 5], ["entregue", 3, null]),
      LIGADOS,
    );
    expect(situacoes).toEqual(["lida", "entregue", "aguardando_entrega"]);
    expect(ultimoEnvio).toMatchObject({ enviada_em: hora(4), recebeu: "ainda_nao", leu: "ainda_nao", respondeu: false });
  });

  it("should never say 'not received' when the notices did not exist for that message", () => {
    const antes = classificarConversa([equipe("m", 0)], new Map(), LIGADOS);
    const pararam = classificarConversa([equipe("m", 9)], new Map(), { desde: hora(1), ate: hora(8) });
    const desligados = classificarConversa([equipe("m", 5)], new Map(), DESLIGADOS);
    for (const { situacoes, ultimoEnvio } of [antes, pararam, desligados]) {
      expect(situacoes).toEqual(["enviada"]);
      expect(ultimoEnvio).toMatchObject({ recebeu: "sem_aviso", leu: "sem_aviso", respondeu: false });
    }
  });

  it("should take an answer as proof of delivery even without a notice", () => {
    const { situacoes, ultimoEnvio } = classificarConversa([equipe("m", 2), familia(3)], new Map(), DESLIGADOS);
    expect(situacoes).toEqual(["respondida", null]);
    expect(ultimoEnvio).toEqual({
      enviada_em: hora(2), recebeu: "sim", recebeu_em: null, leu: "sim", leu_em: null, respondeu: true, respondeu_em: hora(3),
    });
  });

  it("should not count the other parent's answer nor one from before the message", () => {
    const { situacoes, ultimoEnvio } = classificarConversa([familia(1), equipe("m", 2), familia(3, "B")], new Map(), LIGADOS);
    expect(situacoes).toEqual([null, "aguardando_entrega", null]);
    expect(ultimoEnvio?.respondeu).toBe(false);
  });

  it("should report no send when the team never wrote", () => {
    expect(classificarConversa([familia(1)], new Map(), LIGADOS).ultimoEnvio).toBeNull();
  });
});
