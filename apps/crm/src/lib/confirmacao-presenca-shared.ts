import { z } from "zod";

import TEXTOS from "./confirmacao-presenca-textos.json";

// ════════════════════════════════════════════════════════════════════════
// Confirmação de presença da Reunião Estratégica — schema, tipos e textos.
//
// Fora do arquivo de actions porque módulo "use server" só exporta funções
// async (mesma regra do chatbot-boas-vindas-shared.ts).
//
// Os textos são uma CÓPIA de functions/fluxo-engine/confirmacao-presenca-textos.json
// (o motor e o Engine não compartilham build). O guard
// tests/confirmacao-presenca-invariants.test.js exige as duas cópias iguais.
// ════════════════════════════════════════════════════════════════════════

export const PRESENCA_CHAVE = "confirmacao_presenca";
export const PRESENCA_GATILHO = "confirmacao_presenca";

export const MODOS_PRESENCA = ["desligado", "teste", "global"] as const;
export type ModoPresenca = (typeof MODOS_PRESENCA)[number];

const telefoneSchema = z
  .string()
  .trim()
  .transform((t) => t.replace(/\D/g, ""))
  .pipe(z.string().min(10, "Telefone curto demais — inclua DDI e DDD.").max(15, "Telefone longo demais."));

export const presencaConfigSchema = z.object({
  modo: z.enum(MODOS_PRESENCA),
  testadores: z.array(telefoneSchema).max(20, "No máximo 20 números de teste.").default([]),
  teste_acelerado: z.boolean().default(true),
});

export type PresencaConfig = z.infer<typeof presencaConfigSchema>;

/** Fail-closed: qualquer leitura com erro mostra (e trata) o fluxo como DESLIGADO. */
export const PRESENCA_CONFIG_PADRAO: PresencaConfig = { modo: "desligado", testadores: [], teste_acelerado: true };

export const ROTULO_MODO_PRESENCA: Record<ModoPresenca, string> = {
  desligado: "Desligado",
  teste: "Em teste",
  global: "Ligado para todos",
};

/** O que o motor de fato faz: as duas travas juntas. */
export function modoEfetivoPresenca(ativo: boolean, config: PresencaConfig): ModoPresenca {
  return ativo ? config.modo : "desligado";
}

// ─── Status da reunião no deal (deals.reuniao_confirmacao) ───────────────
export const STATUS_PRESENCA = ["pendente", "confirmada", "remarcada", "sem_resposta"] as const;
export type StatusPresenca = (typeof STATUS_PRESENCA)[number];

export const ROTULO_STATUS_PRESENCA: Record<StatusPresenca, string> = {
  pendente: "Confirmação pedida",
  confirmada: "Presença confirmada",
  remarcada: "Família pediu para remarcar",
  sem_resposta: "Sem confirmação",
};

export const TOM_STATUS_PRESENCA: Record<StatusPresenca, "blue" | "green" | "orange" | "red"> = {
  pendente: "blue",
  confirmada: "green",
  remarcada: "orange",
  sem_resposta: "red",
};

const PREFIXO_SEM_EVENTO = "inicio:";

/**
 * Status válido para a reunião ATUAL do deal. O motor grava em
 * `reuniao_confirmacao_evento` a reunião a que o status se refere: evento +
 * horário (`<evento>@<início ISO>`, ou `inicio:<início ISO>` sem evento). Se o
 * deal já aponta para outro evento (remarcou) ou o mesmo evento foi arrastado
 * para outro horário, o status antigo não vale mais.
 */
export function statusPresencaDoDeal(deal: {
  reuniao_confirmacao?: string | null;
  reuniao_confirmacao_evento?: string | null;
  google_calendar_event_id?: string | null;
  reuniao_data?: string | null;
}): StatusPresenca | null {
  const status = deal.reuniao_confirmacao;
  if (!status || !(STATUS_PRESENCA as readonly string[]).includes(status)) return null;
  const inicio = Date.parse(deal.reuniao_data ?? "");
  if (Number.isNaN(inicio)) return null;
  const chave = deal.reuniao_confirmacao_evento ?? "";
  const separador = chave.lastIndexOf("@");
  const [evento, quando] = chave.startsWith(PREFIXO_SEM_EVENTO)
    ? [null, chave.slice(PREFIXO_SEM_EVENTO.length)]
    : [separador > 0 ? chave.slice(0, separador) : chave, separador > 0 ? chave.slice(separador + 1) : ""];
  if ((deal.google_calendar_event_id || null) !== evento) return null;
  return Date.parse(quando) === inicio ? (status as StatusPresenca) : null;
}

// ─── Textos (iguais aos do motor) ────────────────────────────────────────
export type IdiomaPresenca = "pt" | "en" | "es";
export const IDIOMAS_PRESENCA: IdiomaPresenca[] = ["pt", "en", "es"];

interface TextosIdioma {
  confirmacao: string;
  confirmada: string;
  certeza: string;
  remarcar: string;
  segundo_pedido: string;
  uma_hora: string;
  card_agenda: { titulo: string; descricao: string };
}

const T = TEXTOS as unknown as Record<IdiomaPresenca, TextosIdioma> & {
  ceo: { remarcada: string; remarcada_sem_liberar: string; sem_confirmacao: string };
};

export interface MensagemPresenca {
  codigo: string;
  quando: string;
  texto: string;
  card?: { titulo: string; descricao: string };
  interna?: boolean;
}

/** O roteiro inteiro num idioma, na ordem em que a família recebe. */
export function roteiroPresenca(idioma: IdiomaPresenca): MensagemPresenca[] {
  const t = T[idioma];
  const lista: MensagemPresenca[] = [
    {
      codigo: "Véspera",
      quando: "24h antes, para quem agendou com 24h ou mais de antecedência",
      texto: t.confirmacao,
    },
    { codigo: "Respondeu 1", quando: "Confirmou a presença (também vale “sim”, “ok”, “confirmado”)", texto: t.confirmada },
    {
      codigo: "Respondeu 2",
      quando: "Pediu para remarcar: antes de liberar o horário, o fluxo confirma. 1 aqui mantém a reunião",
      texto: t.certeza,
    },
    {
      codigo: "Remarcar",
      quando:
        "Confirmou que quer remarcar: o horário é liberado na agenda e o CEO é avisado. Sem novo agendamento em 48h, recebe o Follow-up 1",
      texto: t.remarcar,
      card: t.card_agenda,
    },
    { codigo: "3h antes", quando: "Só para quem ainda não respondeu", texto: t.segundo_pedido },
    { codigo: "1h antes", quando: "Toda reunião mantida, confirmada ou não", texto: t.uma_hora },
  ];
  if (idioma === "pt") {
    lista.push(
      { codigo: "CEO · remarcada", quando: "WhatsApp do CEO + sino do Engine", texto: T.ceo.remarcada, interna: true },
      {
        codigo: "CEO · sem confirmação",
        quando: "1h antes, se a confirmação foi pedida e não veio",
        texto: T.ceo.sem_confirmacao,
        interna: true,
      },
    );
  }
  return lista;
}

// ─── Painel ──────────────────────────────────────────────────────────────
export interface ReuniaoPresenca {
  execucaoId: string;
  dealId: string | null;
  atleta: string | null;
  responsavel: string | null;
  inicio: string | null;
  etapa: string | null;
  status: string;
  motivoFim: string | null;
  teste: boolean;
}

export interface ResumoPresenca {
  reunioes: number;
  pedidas: number;
  confirmadas: number;
  remarcadas: number;
  semResposta: number;
}

export interface PresencaPainel {
  /** false = migration não aplicada neste ambiente (linha do fluxo ausente). */
  disponivel: boolean;
  ativo: boolean;
  config: PresencaConfig;
  resumo: ResumoPresenca;
  reunioes: ReuniaoPresenca[];
  periodoDias: number;
  erro: string | null;
}

export const RESUMO_PRESENCA_VAZIO: ResumoPresenca = {
  reunioes: 0,
  pedidas: 0,
  confirmadas: 0,
  remarcadas: 0,
  semResposta: 0,
};

const ETAPA_PRESENCA: Record<string, string> = {
  agendada: "Aguardando a véspera",
  aguardando: "Confirmação pedida",
  certeza: "Perguntamos se quer mesmo remarcar",
  confirmada: "Presença confirmada",
  remarcada: "Remarcou — aguardando novo agendamento",
};

const MOTIVO_FIM_PRESENCA: Record<string, string> = {
  reuniao: "Reunião aconteceu",
  reuniao_passou: "Reunião aconteceu",
  reuniao_mudou: "Reunião mudou de horário",
  etapa_mudou: "Deal saiu de Reunião marcada",
  deal_removido: "Deal removido",
  reagendou: "Remarcou e agendou de novo",
  followup_enviado: "Remarcou e recebeu o Follow-up 1",
  followup_desligado: "Remarcou (Follow-up 1 desligado)",
  followup_pulado_teste: "Remarcou (teste: Follow-up 1 não enviado)",
  deal_mudou: "Remarcou — deal mudou de etapa",
  sem_formulario: "Remarcou (sem formulário para o Follow-up 1)",
};

export function descreverReuniao(r: ReuniaoPresenca): { rotulo: string; tom: "green" | "orange" | "red" | "blue" | "neutral" } {
  if (r.status === "ativa" || r.status === "aguardando_resposta") {
    const tom = r.etapa === "confirmada" ? "green" : r.etapa === "remarcada" || r.etapa === "certeza" ? "orange" : "blue";
    return { rotulo: ETAPA_PRESENCA[r.etapa ?? ""] ?? "Em andamento", tom };
  }
  if (r.etapa === "confirmada") return { rotulo: "Presença confirmada", tom: "green" };
  return { rotulo: MOTIVO_FIM_PRESENCA[r.motivoFim ?? ""] ?? "Encerrada", tom: "neutral" };
}
