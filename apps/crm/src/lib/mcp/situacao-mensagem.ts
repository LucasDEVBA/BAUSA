// ════════════════════════════════════════════════════════════════════════
// "O lead recebeu? leu? respondeu?" — regra pura, sem banco.
//
// Duas fontes: os avisos da Z-API (whatsapp_status_entrega, só de quando o
// webhook de status foi ligado em diante) e o próprio espelho: resposta depois
// da mensagem prova que ela chegou. Sem aviso NÃO é "não recebeu": quem lê
// precisa saber a diferença, por isso `sem_aviso` existe.
// ════════════════════════════════════════════════════════════════════════

export type SituacaoEnvio = "enviada" | "aguardando_entrega" | "entregue" | "lida" | "respondida";
export type Confirmacao = "sim" | "ainda_nao" | "sem_aviso";

export interface AvisoEntrega {
  entregueEm: string | null;
  lidaEm: string | null;
}

/** Período em que a falta de aviso significa algo. `ate` null = os avisos seguem chegando. */
export interface CoberturaAvisos {
  /** 1º aviso recebido na história; null = os avisos não estão ligados. */
  desde: string | null;
  ate: string | null;
}

export interface MensagemConversa {
  messageId: string;
  /** Chave do número (a família pode ter dois: responsável e atleta). */
  numero: string;
  daEquipe: boolean;
  em: string | null;
}

export interface Acompanhamento {
  enviada_em: string | null;
  recebeu: Confirmacao;
  recebeu_em: string | null;
  leu: Confirmacao;
  leu_em: string | null;
  respondeu: boolean;
  respondeu_em: string | null;
}

interface FatosEnvio {
  em: string | null;
  aviso: AvisoEntrega | undefined;
  respondidaEm: string | null | undefined;
  cobertura: CoberturaAvisos;
}

/** A mensagem é de quando os avisos já chegavam? Só aí a falta de aviso significa algo. */
const cobertaPorAvisos = (em: string | null, { desde, ate }: CoberturaAvisos): boolean =>
  em !== null && desde !== null && Date.parse(em) >= Date.parse(desde) && (ate === null || Date.parse(em) <= Date.parse(ate));

/** 1ª resposta da família depois da mensagem `i`, no mesmo número. undefined = não respondeu. */
function respostaDepoisDe(mensagens: readonly MensagemConversa[], i: number): MensagemConversa | undefined {
  return mensagens.slice(i + 1).find((m) => !m.daEquipe && m.numero === mensagens[i].numero);
}

function acompanhar({ em, aviso, respondidaEm, cobertura }: FatosEnvio): Acompanhamento {
  const respondeu = respondidaEm !== undefined;
  const semFato: Confirmacao = cobertaPorAvisos(em, cobertura) ? "ainda_nao" : "sem_aviso";
  return {
    enviada_em: em,
    recebeu: respondeu || aviso ? "sim" : semFato,
    recebeu_em: aviso?.entregueEm ?? null,
    leu: respondeu || aviso?.lidaEm ? "sim" : semFato,
    leu_em: aviso?.lidaEm ?? null,
    respondeu,
    respondeu_em: respondidaEm ?? null,
  };
}

function situacaoDe(a: Acompanhamento): SituacaoEnvio {
  if (a.leu_em) return "lida";
  if (a.respondeu) return "respondida";
  if (a.recebeu === "sim") return "entregue";
  return a.recebeu === "ainda_nao" ? "aguardando_entrega" : "enviada";
}

export interface ConversaClassificada {
  /** Uma por mensagem, na mesma ordem; null nas da família. */
  situacoes: (SituacaoEnvio | null)[];
  /** O caminho da ÚLTIMA mensagem da equipe. null = a equipe nunca escreveu. */
  ultimoEnvio: Acompanhamento | null;
}

/** `mensagens` da mais antiga para a mais nova. */
export function classificarConversa(
  mensagens: readonly MensagemConversa[],
  avisos: ReadonlyMap<string, AvisoEntrega>,
  cobertura: CoberturaAvisos,
): ConversaClassificada {
  let ultimoEnvio: Acompanhamento | null = null;
  const situacoes = mensagens.map((m, i) => {
    if (!m.daEquipe) return null;
    const resposta = respostaDepoisDe(mensagens, i);
    const caminho = acompanhar({
      em: m.em,
      aviso: avisos.get(m.messageId),
      respondidaEm: resposta ? resposta.em : undefined,
      cobertura,
    });
    ultimoEnvio = caminho;
    return situacaoDe(caminho);
  });
  return { situacoes, ultimoEnvio };
}
