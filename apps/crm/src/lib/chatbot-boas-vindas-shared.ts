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

// "saber_mais" só existe nas conversas de antes de 18/12 (a opção virou "Tenho uma dúvida").
export const PERFIS_CHATBOT = ["pai", "atleta", "coach", "duvida", "saber_mais"] as const;
export type PerfilChatbot = (typeof PERFIS_CHATBOT)[number];
export const ROTULO_PERFIL: Record<PerfilChatbot, string> = {
  pai: "Pai/mãe",
  atleta: "Atleta",
  coach: "Coach/instituição",
  duvida: "Tinha uma dúvida",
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
  m3_depois: string;
  m3_coach: string;
  card_titulo: string;
  card_descricao: string;
  m8: string;
  opcoes_duvidas: string[];
  lista_duvidas_rotulos: RotulosLista;
  m8_respostas: string[];
  m8_depois: string;
  m4_antes: string;
  m4_depois: string;
  opcoes_m4: string[];
  m5_antes: string;
  m5_depois: string;
  m6_antes: string;
  m6_depois: string;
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
  links_avaliacao: Record<IdiomaChatbot, string>;
  m1: string;
  opcoes_idioma: string[];
  lista_idioma: RotulosLista;
  pt: TextosIdioma;
  en: TextosIdioma;
  es: TextosIdioma;
  entradas: Record<Exclude<OrigemChatbot, "espontaneo">, Record<IdiomaChatbot, string>>;
};

/** Links fixos da Avaliação Estratégica (encurtador do Engine), um por idioma. */
export const LINKS_AVALIACAO: Record<IdiomaChatbot, string> = T.links_avaliacao;
/** Slugs desses links em links_curtos (a parte depois do domínio). */
export const SLUGS_AVALIACAO: string[] = IDIOMAS_CHATBOT.map((i) => new URL(LINKS_AVALIACAO[i]).pathname.slice(1));

const semProtocolo = (url: string) => url.replace(/^https?:\/\//, "");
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
  const link = semProtocolo(LINKS_AVALIACAO[idioma]);
  const comLink = (antes: string, depois: string) => `${antes}\n\n${link}\n\n${depois}`;
  const lista: MensagemRoteiro[] = [];
  if (idioma === "pt") {
    lista.push({
      codigo: "M1",
      quando: "Número de fora do Brasil que chega sem link de entrada (é a única mensagem trilíngue)",
      texto: `${T.m1}\n\n${opcoes(T.opcoes_idioma)}`,
      lista: T.lista_idioma.botao,
    });
  }
  lista.push(
    {
      codigo: "M2",
      quando:
        idioma === "pt"
          ? "Número +55 ou link de entrada em português. Depois do M1, começa com “Perfeito.” no lugar das boas-vindas"
          : `Link de entrada em ${ROTULO_IDIOMA[idioma].toLowerCase()} ou escolha no M1`,
      texto: `${t.m2_direto}\n\n${opcoes(t.opcoes_perfil)}`,
      lista: t.lista.botao,
    },
    { codigo: "M3 · pai/mãe", quando: "Respondeu 1", texto: comLink(t.m3_pai, t.m3_depois), card },
    { codigo: "M3 · atleta", quando: "Respondeu 2", texto: comLink(t.m3_atleta, t.m3_depois), card },
    {
      codigo: "M3 · coach",
      quando: "Respondeu 3. Sem card e sem lembretes: o bot encerra a conversa",
      texto: t.m3_coach,
    },
    {
      codigo: "M8",
      quando: "Respondeu 4, “Tenho uma dúvida” no M4 ou 1 depois de qualquer card",
      texto: `${t.m8}\n\n${opcoes(t.opcoes_duvidas)}`,
      lista: t.lista_duvidas_rotulos.botao,
    },
    ...t.m8_respostas.map((resposta, i) => ({
      codigo: `M8 · ${i + 1}`,
      quando: `Escolheu “${t.opcoes_duvidas[i]}”`,
      texto: comLink(resposta, t.m8_depois),
      card,
    })),
    {
      codigo: "M4",
      quando: "24h depois do último card, se ainda não preencheu. Só sai das 9h às 20h (Brasília)",
      texto: comLink(t.m4_antes, `${t.m4_depois}\n${opcoes(t.opcoes_m4)}`),
      card,
      lista: t.lista.botao,
      notaLista: "Com as opções clicáveis, sai em duas mensagens: primeiro o card, depois a pergunta com a lista.",
    },
    {
      codigo: "M5",
      quando: "3 dias depois do M4, sem preencher. Último lembrete, também só das 9h às 20h",
      texto: comLink(t.m5_antes, t.m5_depois),
      card,
    },
    {
      codigo: "M6",
      quando: "Pediu atendente, mandou áudio/foto ou errou as opções pela 3ª vez. Automático: ninguém da equipe é chamado",
      texto: comLink(t.m6_antes, t.m6_depois),
      card,
    },
    { codigo: "M7", quando: "Respondeu “agora não” no M4. Entra na nutrição e não recebe mais lembretes", texto: t.m7 },
    {
      codigo: "M9",
      quando: "Respondeu fora das opções. Na 2ª vez mostra o M8; na 3ª, o M6 e encerra",
      texto: `${t.m9}\n\n1 …\n2 …`,
      lista: t.lista.botao,
    },
    { codigo: "M10", quando: "Escreveu SAIR / STOP / SALIR. Nunca mais recebe", texto: t.m10 },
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
  /** Pediu para falar com alguém (recebeu o M6) — ou foi passada à equipe antes de 18/12. */
  pediuAtendimento: boolean;
  /** Abriu o M8 (dúvidas frequentes) ao menos uma vez. */
  abriuDuvidas: boolean;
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
  /** Cliques nos 3 links fixos da avaliação desde que foram criados (contador; inclui testes e repetições). */
  cliquesLink: number;
  preencheram: number;
  aprovados: number;
  pediramAtendimento: number;
  abriramDuvidas: number;
  coaches: number;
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
  cliquesLink: 0,
  preencheram: 0,
  aprovados: 0,
  pediramAtendimento: 0,
  abriramDuvidas: 0,
  coaches: 0,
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
  coach: "Coach/instituição: recebeu o e-mail do fundador",
  fora_das_opcoes: "Errou as opções 3 vezes (recebeu o M6)",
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
  duvidas: "Vendo as dúvidas frequentes",
  card_enviado: "Recebeu o link da avaliação",
  lembrete_24h: "Recebeu o lembrete de 24h",
};

export function descreverConversa(c: ConversaChatbot): { rotulo: string; tom: "green" | "orange" | "red" | "blue" | "neutral" } {
  if (c.preencheu || c.motivoFim === "virou_lead") return { rotulo: "Preencheu a avaliação", tom: "green" };
  // Só conversas de antes de 18/12: hoje o bot é 100% automático.
  if (c.status === "handoff") return { rotulo: "Passou para a equipe", tom: "orange" };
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
