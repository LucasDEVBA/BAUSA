import "server-only";

import type { createServerSupabaseClient } from "@/lib/supabase-server";
import {
  PRESENCA_CHAVE,
  PRESENCA_CONFIG_PADRAO,
  PRESENCA_GATILHO,
  RESUMO_PRESENCA_VAZIO,
  presencaConfigSchema,
  type PresencaConfig,
  type PresencaPainel,
  type ReuniaoPresenca,
  type ResumoPresenca,
} from "@/lib/confirmacao-presenca-shared";

// ════════════════════════════════════════════════════════════════════════
// Dados do card "Confirmação de presença" (aba Automações → Chatbot).
// Tudo sai das execuções do fluxo (fluxo_execucoes.variaveis): uma por
// reunião, com a etapa e os carimbos de cada mensagem.
// ════════════════════════════════════════════════════════════════════════

type SupabaseServer = Awaited<ReturnType<typeof createServerSupabaseClient>>;

const PERIODO_DIAS = 30;
const DIA_MS = 86_400_000;
const MAX_EXECUCOES = 1000;
const REUNIOES_NA_LISTA = 20;

interface ExecucaoRow {
  id: string;
  status: string;
  variaveis: Record<string, unknown> | null;
  iniciada_em: string;
}

const texto = (v: unknown) => (typeof v === "string" && v ? v : null);
const tail = (v: unknown) => String(v ?? "").replace(/\D/g, "").slice(-8);

function lerConfig(bruto: unknown): PresencaConfig {
  try {
    const v = typeof bruto === "string" ? JSON.parse(bruto) : bruto;
    const parsed = presencaConfigSchema.safeParse(v);
    return parsed.success ? parsed.data : PRESENCA_CONFIG_PADRAO;
  } catch {
    return PRESENCA_CONFIG_PADRAO;
  }
}

function montarReuniao(row: ExecucaoRow, testadores: Set<string>): ReuniaoPresenca {
  const v = row.variaveis ?? {};
  return {
    execucaoId: row.id,
    dealId: texto(v.deal_id),
    atleta: texto(v.nome_atleta),
    responsavel: texto(v.nome_responsavel),
    inicio: texto(v.inicio),
    etapa: texto(v.etapa),
    status: row.status,
    motivoFim: texto(v.motivo_fim),
    teste: testadores.has(tail(v.telefone)),
  };
}

function somarResumo(rows: ExecucaoRow[]): ResumoPresenca {
  const resumo = { ...RESUMO_PRESENCA_VAZIO };
  for (const row of rows) {
    const v = row.variaveis ?? {};
    resumo.reunioes += 1;
    if (v.confirmacao_em) resumo.pedidas += 1;
    if (v.confirmada_em || v.etapa === "confirmada") resumo.confirmadas += 1;
    if (v.remarcada_em) resumo.remarcadas += 1;
    if (v.ceo_sem_confirmacao_em) resumo.semResposta += 1;
  }
  return resumo;
}

/** Leitura fail-closed: erro mostra o fluxo como desligado, nunca como ligado. */
export async function carregarPainelPresenca(supabase: SupabaseServer): Promise<PresencaPainel> {
  const base: PresencaPainel = {
    disponivel: false,
    ativo: false,
    config: PRESENCA_CONFIG_PADRAO,
    resumo: RESUMO_PRESENCA_VAZIO,
    reunioes: [],
    periodoDias: PERIODO_DIAS,
    erro: null,
  };

  try {
    const [fluxoRes, cfgRes] = await Promise.all([
      supabase.from("fluxos").select("id, ativo").eq("gatilho", PRESENCA_GATILHO).is("deleted_at", null).maybeSingle(),
      supabase.from("configuracoes_sistema").select("valor").eq("chave", PRESENCA_CHAVE).maybeSingle(),
    ]);
    if (fluxoRes.error) throw new Error(`fluxos: ${fluxoRes.error.message}`);
    if (!fluxoRes.data) return base;
    const config = cfgRes.data ? lerConfig(cfgRes.data.valor) : PRESENCA_CONFIG_PADRAO;
    const painel: PresencaPainel = { ...base, disponivel: true, ativo: fluxoRes.data.ativo === true, config };

    const desde = new Date(Date.now() - PERIODO_DIAS * DIA_MS).toISOString();
    const execRes = await supabase
      .from("fluxo_execucoes")
      .select("id, status, variaveis, iniciada_em")
      .eq("fluxo_id", fluxoRes.data.id)
      .gte("iniciada_em", desde)
      .order("iniciada_em", { ascending: false })
      .limit(MAX_EXECUCOES);
    if (execRes.error) throw new Error(`execucoes: ${execRes.error.message}`);

    const rows = (execRes.data ?? []) as unknown as ExecucaoRow[];
    const testadores = new Set(config.testadores.map(tail));
    const reunioes = rows.map((r) => montarReuniao(r, testadores));
    painel.resumo = somarResumo(rows.filter((_, i) => !reunioes[i].teste));
    // Próximas primeiro (abertas, pela hora da reunião); depois as encerradas.
    const abertas = reunioes
      .filter((r) => r.status === "ativa" || r.status === "aguardando_resposta")
      .sort((a, b) => Date.parse(a.inicio ?? "") - Date.parse(b.inicio ?? ""));
    const encerradas = reunioes.filter((r) => r.status !== "ativa" && r.status !== "aguardando_resposta");
    painel.reunioes = [...abertas, ...encerradas].slice(0, REUNIOES_NA_LISTA);
    return painel;
  } catch (err) {
    console.error({ level: "error", action: "presenca_painel", error: String(err) });
    return { ...base, erro: "Não foi possível ler a confirmação de presença." };
  }
}
