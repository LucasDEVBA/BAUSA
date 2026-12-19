import "server-only";

import type { createServerSupabaseClient } from "@/lib/supabase-server";
import {
  CHATBOT_CHAVE,
  CHATBOT_CONFIG_PADRAO,
  CHATBOT_GATILHO,
  FUNIL_VAZIO,
  PERFIS_CHATBOT,
  SLUGS_AVALIACAO,
  chatbotConfigSchema,
  type ChatbotConfig,
  type ChatbotPainel,
  type ConversaChatbot,
  type FunilChatbot,
  type IdiomaChatbot,
  type OrigemChatbot,
  type PerfilChatbot,
  type StatusConversa,
} from "@/lib/chatbot-boas-vindas-shared";

// ════════════════════════════════════════════════════════════════════════
// Dados da aba Automações → Chatbot.
//
// "Preencheu" é medido pelo TELEFONE (8 dígitos finais) cruzado com
// form_submissions depois da entrada no bot — não pela UTM: o formulário
// guarda a UTM do PRIMEIRO acesso, então quem já tinha visitado o site
// pelo Instagram chegaria sem a marca do chatbot.
//
// "Cliques no link" é o contador dos 3 links fixos da avaliação (encurtador):
// o link não leva dado do contato, então é total de cliques, não de pessoas.
// ════════════════════════════════════════════════════════════════════════

type SupabaseServer = Awaited<ReturnType<typeof createServerSupabaseClient>>;

const PERIODO_DIAS = 30;
const DIA_MS = 86_400_000;
const MAX_EXECUCOES = 2000;
const CONVERSAS_NA_LISTA = 25;

interface ExecucaoRow {
  id: string;
  status: StatusConversa;
  variaveis: Record<string, unknown> | null;
  iniciada_em: string;
  updated_at: string | null;
  fluxo_contatos: { nome: string | null; externo_id: string } | { nome: string | null; externo_id: string }[] | null;
}

interface SubmissaoRow {
  guardian_whatsapp: string | null;
  guardian_whatsapp_2: string | null;
  athlete_whatsapp: string | null;
  submitted_at: string | null;
  aprovacao_status: string | null;
}

const tail8 = (v: unknown) => String(v ?? "").replace(/\D/g, "").slice(-8);
const texto = (v: unknown) => (typeof v === "string" && v ? v : null);
const umDe = <T extends string>(v: unknown, validos: readonly T[]): T | null =>
  typeof v === "string" && (validos as readonly string[]).includes(v) ? (v as T) : null;

function lerConfig(bruto: unknown): ChatbotConfig {
  try {
    const v = typeof bruto === "string" ? JSON.parse(bruto) : bruto;
    const parsed = chatbotConfigSchema.safeParse(v);
    return parsed.success ? parsed.data : CHATBOT_CONFIG_PADRAO;
  } catch {
    return CHATBOT_CONFIG_PADRAO;
  }
}

/** Primeira submissão do telefone depois do instante dado (ou null). */
function indexarSubmissoes(rows: SubmissaoRow[]) {
  const porTail = new Map<string, SubmissaoRow[]>();
  for (const r of rows) {
    for (const t of new Set([tail8(r.guardian_whatsapp), tail8(r.guardian_whatsapp_2), tail8(r.athlete_whatsapp)])) {
      if (t.length < 8) continue;
      const lista = porTail.get(t) ?? [];
      lista.push(r);
      porTail.set(t, lista);
    }
  }
  return (telefone: string, desdeIso: string): SubmissaoRow | null => {
    const desde = Date.parse(desdeIso);
    const lista = porTail.get(tail8(telefone)) ?? [];
    return lista.find((s) => Date.parse(s.submitted_at ?? "") >= desde) ?? null;
  };
}

function montarConversa(row: ExecucaoRow, preencheu: boolean): ConversaChatbot {
  const v = row.variaveis ?? {};
  const contato = Array.isArray(row.fluxo_contatos) ? row.fluxo_contatos[0] : row.fluxo_contatos;
  return {
    id: row.id,
    nome: contato?.nome ?? null,
    telefone: contato?.externo_id ?? "",
    idioma: umDe<IdiomaChatbot>(v.idioma, ["pt", "en", "es"]),
    perfil: umDe<PerfilChatbot>(v.perfil, PERFIS_CHATBOT),
    origem: umDe<OrigemChatbot>(v.origem, ["instagram", "site", "anuncio", "espontaneo"]),
    pediuAtendimento: Boolean(texto(v.pediu_atendimento_em)) || row.status === "handoff",
    abriuDuvidas: Boolean(texto(v.duvidas_em)),
    etapa: texto(v.etapa),
    status: row.status,
    motivoFim: texto(v.motivo_fim),
    teste: v.teste === true,
    preencheu,
    iniciadaEm: row.iniciada_em,
    atualizadaEm: row.updated_at,
  };
}

function somarFunil(conversas: ConversaChatbot[], aprovados: number, cliquesLink: number): FunilChatbot {
  const funil: FunilChatbot = {
    ...FUNIL_VAZIO,
    porIdioma: { ...FUNIL_VAZIO.porIdioma },
    porOrigem: { ...FUNIL_VAZIO.porOrigem },
    cliquesLink,
    aprovados,
  };
  for (const c of conversas) {
    funil.entraram += 1;
    if (c.perfil) funil.escolheramPerfil += 1;
    if (c.preencheu) funil.preencheram += 1;
    if (c.pediuAtendimento) funil.pediramAtendimento += 1;
    if (c.abriuDuvidas) funil.abriramDuvidas += 1;
    if (c.perfil === "coach") funil.coaches += 1;
    if (c.motivoFim === "agora_nao") funil.agoraNao += 1;
    if (c.motivoFim === "sair") funil.sairam += 1;
    if (c.motivoFim === "sem_resposta" || c.motivoFim === "sem_resposta_final") funil.semResposta += 1;
    if (c.idioma) funil.porIdioma[c.idioma] += 1;
    funil.porOrigem[c.origem ?? "espontaneo"] += 1;
  }
  return funil;
}

export async function carregarPainelChatbot(supabase: SupabaseServer): Promise<ChatbotPainel> {
  const base: ChatbotPainel = {
    disponivel: false,
    ativo: false,
    config: CHATBOT_CONFIG_PADRAO,
    funil: FUNIL_VAZIO,
    conversas: [],
    periodoDias: PERIODO_DIAS,
    erro: null,
  };

  try {
    const [botRes, cfgRes] = await Promise.all([
      supabase.from("fluxos").select("id, ativo").eq("gatilho", CHATBOT_GATILHO).is("deleted_at", null).maybeSingle(),
      supabase.from("configuracoes_sistema").select("valor").eq("chave", CHATBOT_CHAVE).maybeSingle(),
    ]);
    if (botRes.error) throw new Error(`fluxos: ${botRes.error.message}`);
    if (!botRes.data) return base;
    const config = cfgRes.data ? lerConfig(cfgRes.data.valor) : CHATBOT_CONFIG_PADRAO;
    const painel: ChatbotPainel = { ...base, disponivel: true, ativo: botRes.data.ativo === true, config };

    const desde = new Date(Date.now() - PERIODO_DIAS * DIA_MS).toISOString();
    const [execRes, subRes, linksRes] = await Promise.all([
      supabase
        .from("fluxo_execucoes")
        .select("id, status, variaveis, iniciada_em, updated_at, fluxo_contatos(nome, externo_id)")
        .eq("fluxo_id", botRes.data.id)
        .gte("iniciada_em", desde)
        .order("iniciada_em", { ascending: false })
        .limit(MAX_EXECUCOES),
      supabase
        .from("form_submissions")
        .select("guardian_whatsapp, guardian_whatsapp_2, athlete_whatsapp, submitted_at, aprovacao_status")
        .gte("submitted_at", desde)
        .order("submitted_at", { ascending: true })
        .limit(5000),
      supabase.from("links_curtos").select("cliques").in("slug", SLUGS_AVALIACAO).is("deleted_at", null),
    ]);
    if (execRes.error) throw new Error(`execucoes: ${execRes.error.message}`);
    // Sem submissões/links o painel continua (só os números dependentes zeram).
    if (subRes.error) console.error({ level: "warn", action: "chatbot_painel_submissoes", error: subRes.error.message });
    if (linksRes.error) console.error({ level: "warn", action: "chatbot_painel_links", error: linksRes.error.message });

    const acharSubmissao = indexarSubmissoes((subRes.data ?? []) as SubmissaoRow[]);
    const cliquesLink = ((linksRes.data ?? []) as Array<{ cliques: number | null }>).reduce(
      (total, l) => total + (Number(l.cliques) || 0),
      0,
    );
    const rows = (execRes.data ?? []) as unknown as ExecucaoRow[];

    let aprovados = 0;
    const conversas = rows.map((row) => {
      const contato = Array.isArray(row.fluxo_contatos) ? row.fluxo_contatos[0] : row.fluxo_contatos;
      const sub = contato ? acharSubmissao(contato.externo_id, row.iniciada_em) : null;
      const c = montarConversa(row, Boolean(sub) || row.variaveis?.motivo_fim === "virou_lead");
      if (!c.teste && sub?.aprovacao_status === "aprovado") aprovados += 1;
      return c;
    });

    painel.funil = somarFunil(conversas.filter((c) => !c.teste), aprovados, cliquesLink);
    painel.conversas = conversas.slice(0, CONVERSAS_NA_LISTA);
    return painel;
  } catch (err) {
    console.error({ level: "error", action: "chatbot_painel", error: String(err) });
    // Fail-closed na tela também: erro nunca aparece como "ligado".
    return { ...base, erro: "Não foi possível carregar o chatbot agora." };
  }
}
