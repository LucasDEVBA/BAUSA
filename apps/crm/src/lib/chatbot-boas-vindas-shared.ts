import { z } from "zod";

import TEXTOS from "./chatbot-boas-vindas-textos.json";

// ════════════════════════════════════════════════════════════════════════
// Chatbot de boas-vindas do WhatsApp — schema, tipos, textos e links.
//
// Fora do arquivo de actions porque módulo "use server" só exporta funções
// async (mesma regra do fluxos-escopo-shared.ts).
//
// Os textos são uma CÓPIA de functions/fluxo-engine/boas-vindas-textos.json
// (o motor e o Engine não compartilham build). O guard
// tests/chatbot-boas-vindas-invariants.test.js exige as duas cópias iguais.
// ════════════════════════════════════════════════════════════════════════

export const CHATBOT_CHAVE = "chatbot_boas_vindas";
export const CHATBOT_GATILHO = "boas_vindas";

export const MODOS_CHATBOT = ["desligado", "teste", "global"] as const;
export type ModoChatbot = (typeof MODOS_CHATBOT)[number];

const telefoneSchema = z
  .string()
  .trim()
  .transform((t) => t.replace(/\D/g, ""))
  .pipe(z.string().min(10, "Telefone curto demais — inclua DDI e DDD.").max(15, "Telefone longo demais."));

export const chatbotConfigSchema = z.object({
  modo: z.enum(MODOS_CHATBOT),
  testadores: z.array(telefoneSchema).max(20, "No máximo 20 números de teste.").default([]),
  teste_acelerado: z.boolean().default(true),
  // Perguntas com lista clicável (Z-API /send-option-list). Nasce desligada.
  opcoes_clicaveis: z.boolean().default(false),
  numero_whatsapp: z.union([telefoneSchema, z.literal("")]).optional(),
});

export type ChatbotConfig = z.infer<typeof chatbotConfigSchema>;

/** Fail-closed: qualquer leitura com erro mostra (e trata) o bot como DESLIGADO. */
export const CHATBOT_CONFIG_PADRAO: ChatbotConfig = {
  modo: "desligado",
  testadores: [],
  teste_acelerado: true,
  opcoes_clicaveis: false,
  numero_whatsapp: "",
};

export const ROTULO_MODO: Record<ModoChatbot, string> = {
  desligado: "Desligado",
  teste: "Em teste",
  global: "Ligado para todos",
};

// ─── Textos (iguais aos do motor) ────────────────────────────────────────
export type IdiomaChatbot = "pt" | "en" | "es";
export const IDIOMAS_CHATBOT: IdiomaChatbot[] = ["pt", "en", "es"];
export const ROTULO_IDIOMA: Record<IdiomaChatbot, string> = { pt: "Português", en: "Inglês", es: "Espanhol" };
export const BANDEIRA_IDIOMA: Record<IdiomaChatbot, string> = { pt: "🇧🇷", en: "🇺🇸", es: "🇪🇸" };

export type PerfilChatbot = "pai" | "atleta" | "saber_mais";
export const ROTULO_PERFIL: Record<PerfilChatbot, string> = {
  pai: "Pai/mãe",
  atleta: "Atleta",
  saber_mais: "Quer saber mais",
};

export type OrigemChatbot = "instagram" | "site" | "anuncio" | "espontaneo";
export const ROTULO_ORIGEM: Record<OrigemChatbot, string> = {
  instagram: "Instagram",
  site: "Site",
  anuncio: "Anúncio",
  espontaneo: "Direto no WhatsApp",
};

interface TextosIdioma {
  m2_apos_m1?: string;
  m2_direto: string;
  opcoes_perfil: string[];
  m3_pai: string;
  m3_atleta: string;
  m3_saber_mais: string;
  card_titulo: string;
  card_descricao: string;
  m4_antes: string;
  m4_depois: string;
  opcoes_m4: string[];
  m5_antes: string;
  m5_depois: string;
  m6: string;
  m7: string;
  m9: string;
  m10: string;
  lista: RotulosLista;
}

interface RotulosLista {
  titulo: string;
  botao: string;
}

const T = TEXTOS as unknown as {
  m1: string;
  opcoes_idioma: string[];
  lista_idioma: RotulosLista;
  pt: TextosIdioma;
  en: TextosIdioma;
  es: TextosIdioma;
  entradas: Record<Exclude<OrigemChatbot, "espontaneo">, Record<IdiomaChatbot, string>>;
};

export const LINK_CARD_EXEMPLO = "bolsaatletausa.com/l/…";

const opcoes = (lista: string[]) => lista.map((o, i) => `${i + 1} ${o}`).join("\n");

export interface MensagemRoteiro {
  codigo: string;
  quando: string;
  texto: string;
  card?: { titulo: string; descricao: string };
  /** Rótulo do botão da lista clicável (quando as opções clicáveis estão ligadas). */
  lista?: string;
  /** Observação que só vale com as opções clicáveis ligadas. */
  notaLista?: string;
}

/** O roteiro inteiro num idioma, na ordem em que a pessoa recebe. */
export function roteiroDoIdioma(idioma: IdiomaChatbot): MensagemRoteiro[] {
  const t = T[idioma];
  const card = { titulo: t.card_titulo, descricao: t.card_descricao };
  const m2 = idioma === "pt" && t.m2_apos_m1 ? t.m2_apos_m1 : t.m2_direto;
  const lista: MensagemRoteiro[] = [];
  if (idioma === "pt") {
    lista.push({
      codigo: "M1",
      quando: "Primeira mensagem sem idioma claro (ex.: só um emoji)",
      texto: `${T.m1}\n\n${opcoes(T.opcoes_idioma)}`,
      lista: T.lista_idioma.botao,
    });
  }
  lista.push(
    {
      codigo: "M2",
      quando: idioma === "pt" ? "Idioma escolhido no M1 (sem o M1, abre com as boas-vindas)" : "Primeira mensagem em " + ROTULO_IDIOMA[idioma].toLowerCase() + " ou escolha no M1",
      texto: `${idioma === "pt" ? m2 : t.m2_direto}\n\n${opcoes(t.opcoes_perfil)}`,
      lista: t.lista.botao,
    },
    { codigo: "M3 · pai/mãe", quando: "Respondeu 1", texto: t.m3_pai, card },
    { codigo: "M3 · atleta", quando: "Respondeu 2", texto: t.m3_atleta, card },
    { codigo: "M3 · saber mais", quando: "Respondeu 3", texto: t.m3_saber_mais, card },
    {
      codigo: "M4",
      quando: "24h depois do card, se ainda não preencheu",
      texto: `${t.m4_antes}\n\n${LINK_CARD_EXEMPLO}\n\n${t.m4_depois}\n${opcoes(t.opcoes_m4)}`,
      card,
      lista: t.lista.botao,
      notaLista: "Com as opções clicáveis, sai em duas mensagens: primeiro o card, depois a pergunta com a lista.",
    },
    {
      codigo: "M5",
      quando: "3 dias depois do M4, sem resposta e sem preencher — última mensagem",
      texto: `${t.m5_antes}\n\n${LINK_CARD_EXEMPLO}\n\n${t.m5_depois}`,
      card,
    },
    { codigo: "M6", quando: "Pediu atendente, tem dúvida, ou respondeu depois do fim — a equipe é avisada", texto: t.m6 },
    { codigo: "M7", quando: "Respondeu “agora não” no M4 — entra na nutrição", texto: t.m7 },
    { codigo: "M9", quando: "Respondeu fora das opções (na 2ª vez, vira M6)", texto: `${t.m9}\n\n1 …\n2 …`, lista: t.lista.botao },
    { codigo: "M10", quando: "Escreveu SAIR / STOP / SALIR — nunca mais recebe", texto: t.m10 },
  );
  return lista;
}

// ─── Links de entrada (wa.me com mensagem pronta) ────────────────────────
// A mensagem pronta diz ao bot o idioma E a origem (métrica por canal).
export interface LinkEntrada {
  origem: Exclude<OrigemChatbot, "espontaneo">;
  idioma: IdiomaChatbot;
  texto: string;
  url: string | null;
}

export function linksDeEntrada(numero: string | undefined): LinkEntrada[] {
  const digitos = String(numero ?? "").replace(/\D/g, "");
  const links: LinkEntrada[] = [];
  for (const origem of ["instagram", "site", "anuncio"] as const) {
    for (const idioma of IDIOMAS_CHATBOT) {
      const texto = T.entradas[origem][idioma];
      links.push({
        origem,
        idioma,
        texto,
        url: digitos.length >= 10 ? `https://wa.me/${digitos}?text=${encodeURIComponent(texto)}` : null,
      });
    }
  }
  return links;
}

// ─── Painel (dados que a aba recebe do servidor) ─────────────────────────
export type StatusConversa = "ativa" | "aguardando_resposta" | "concluida" | "abandonada" | "erro" | "handoff";

export interface ConversaChatbot {
  id: string;
  nome: string | null;
  telefone: string;
  idioma: IdiomaChatbot | null;
  perfil: PerfilChatbot | null;
  origem: OrigemChatbot | null;
  etapa: string | null;
  status: StatusConversa;
  motivoFim: string | null;
  teste: boolean;
  preencheu: boolean;
  iniciadaEm: string;
  atualizadaEm: string | null;
}

export interface FunilChatbot {
  entraram: number;
  escolheramPerfil: number;
  clicaram: number;
  preencheram: number;
  aprovados: number;
  pediramAtendimento: number;
  agoraNao: number;
  sairam: number;
  semResposta: number;
  porIdioma: Record<IdiomaChatbot, number>;
  porOrigem: Record<OrigemChatbot, number>;
}

export interface ChatbotPainel {
  /** false = migration não aplicada neste ambiente (linha do bot ausente). */
  disponivel: boolean;
  ativo: boolean;
  config: ChatbotConfig;
  funil: FunilChatbot;
  conversas: ConversaChatbot[];
  periodoDias: number;
  erro: string | null;
}

export const FUNIL_VAZIO: FunilChatbot = {
  entraram: 0,
  escolheramPerfil: 0,
  clicaram: 0,
  preencheram: 0,
  aprovados: 0,
  pediramAtendimento: 0,
  agoraNao: 0,
  sairam: 0,
  semResposta: 0,
  porIdioma: { pt: 0, en: 0, es: 0 },
  porOrigem: { instagram: 0, site: 0, anuncio: 0, espontaneo: 0 },
};

/** O que o motor de fato faz: as duas travas juntas. */
export function modoEfetivo(ativo: boolean, config: ChatbotConfig): ModoChatbot {
  return ativo ? config.modo : "desligado";
}

const MOTIVO_FIM: Record<string, string> = {
  virou_lead: "Preencheu a avaliação",
  sem_resposta_final: "Recebeu o último lembrete",
  agora_nao: "Disse “agora não”",
  sem_resposta: "Parou de responder",
  sair: "Pediu para sair",
  handoff: "Passou para a equipe",
  equipe_assumiu: "A equipe assumiu",
  atrasado: "Lembrete perdeu a hora",
  reiniciado: "Teste reiniciado",
  optout: "Descadastrado",
  etapa_desconhecida: "Encerrada",
};

const ETAPA: Record<string, string> = {
  idioma: "Escolhendo o idioma",
  perfil: "Escolhendo o perfil",
  card_enviado: "Recebeu o link da avaliação",
  lembrete_24h: "Recebeu o lembrete de 24h",
};

export function descreverConversa(c: ConversaChatbot): { rotulo: string; tom: "green" | "orange" | "red" | "blue" | "neutral" } {
  if (c.preencheu || c.motivoFim === "virou_lead") return { rotulo: "Preencheu a avaliação", tom: "green" };
  if (c.status === "handoff") return { rotulo: "Precisa da equipe", tom: "orange" };
  if (c.status === "erro") {
    const rotulo =
      c.motivoFim === "nao_comecou" ? "Não chegou a começar"
      : c.motivoFim === "falha_apos_envio" ? "Bot parou — confira a conversa"
      : "Erro no envio";
    return { rotulo, tom: "red" };
  }
  if (c.status === "ativa" || c.status === "aguardando_resposta") {
    return { rotulo: ETAPA[c.etapa ?? ""] ?? "Em andamento", tom: "blue" };
  }
  return { rotulo: MOTIVO_FIM[c.motivoFim ?? ""] ?? "Encerrada", tom: "neutral" };
}
