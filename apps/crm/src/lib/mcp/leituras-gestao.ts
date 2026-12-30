import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { fetchCacMetrics, type Period } from "@/lib/cac-queries";
import { runChecksGeral, type CheckResult } from "@/lib/observabilidade-checks";
import { rodarComClienteDelegado } from "@/lib/supabase-delegado";
import {
  fetchCriticalAlertCounts,
  fetchLeadsAguardandoAprovacao,
  fetchUpcomingActions,
  fetchWarRoomMetrics,
} from "@/lib/war-room-queries";

import { ANOTACAO_LEITURA, executar, falha, MS_DIA, ok, SO_QUANDO_CHAMADO, type ContextoServidor } from "./comum";
import { META_TELA } from "./tela";

// ════════════════════════════════════════════════════════════════════════
// Leituras de GESTÃO (v2 do conector): painel executivo, cobrança, CAC e
// saúde do sistema. Reaproveitam as MESMAS consultas das telas do Engine
// (War Room, /financeiro, /marketing, /observabilidade) — mesmos números —
// rodando com o client do token do conector (RLS, somente leitura no banco).
// ════════════════════════════════════════════════════════════════════════

const PERIODOS_CAC = ["30d", "90d", "6m", "12m"] as const satisfies readonly Period[];
const COBRANCA_DIAS_PADRAO = 30;
const COBRANCA_DIAS_MAX = 180;
const COBRANCA_LIMITE = 100;
const DETALHES_POR_CHECK = 5;
const CANAIS_CAC_MAX = 10;

/** Roda consultas do Engine (que montam o próprio client) com o token do conector. */
const comTokenDoConector = <T>(ctx: ContextoServidor, fn: () => Promise<T>): Promise<T> =>
  rodarComClienteDelegado(ctx.supabase, fn);

function registrarPainel(server: McpServer, ctx: ContextoServidor): void {
  registerAppTool(
    server,
    "painel_executivo",
    {
      title: "Painel executivo",
      description:
        SO_QUANDO_CHAMADO +
        "Os números do War Room: receita do mês, pipeline em aberto, taxa de conversão, deals ativos, famílias em " +
        "risco, leads na fila de aprovação, alertas críticos (deals sem próxima ação, parcelas atrasadas…) e as " +
        "próximas ações vencendo.",
      inputSchema: {},
      annotations: ANOTACAO_LEITURA,
      _meta: META_TELA,
    },
    () =>
      executar(ctx, "painel_executivo", async () => {
        const [metricas, alertas, proximas, fila] = await comTokenDoConector(ctx, () =>
          Promise.all([
            fetchWarRoomMetrics(),
            fetchCriticalAlertCounts(),
            fetchUpcomingActions(),
            fetchLeadsAguardandoAprovacao(),
          ]),
        );
        return ok({
          receita_recebida_mes: metricas.mrr_brl,
          receita_ano: metricas.revenue_ytd_brl,
          pipeline_em_aberto: metricas.pipeline_total_brl,
          ticket_medio: metricas.avg_ticket_brl,
          taxa_conversao_pct: metricas.conversion_rate,
          base_da_taxa: metricas.conversion_base,
          deals_ativos: metricas.active_deals_count,
          leads_no_mes: metricas.leads_this_month,
          fechados_no_mes: metricas.closed_this_month,
          familias_ativas: metricas.active_families,
          familias_em_risco: metricas.at_risk_families,
          leads_na_fila_de_aprovacao: fila,
          alertas: {
            deals_sem_proxima_acao_48h: alertas.dealsWithoutAction48h,
            parcelas_atrasadas: alertas.overdueInstallments,
            familias_em_crise: alertas.familiesInCrisis,
            propostas_sem_followup_48h: alertas.proposalsWithoutFollowup48h,
            documentos_urgentes: alertas.docsUrgentes,
          },
          proximas_acoes: proximas.map((a) => ({
            deal_id: a.id,
            atleta: a.athlete_name,
            acao: a.next_action,
            prazo: a.date,
            atrasada: a.is_overdue,
          })),
        });
      }),
  );
}

interface ParcelaCobranca {
  id: string;
  numero_parcela: string;
  valor: number | string;
  vencimento: string;
  status: string;
  metodo: string;
  contrato: {
    deal_id: string;
    deal: { atleta: { nome_completo: string | null; form_submission_id: string | null } | null } | null;
  } | null;
}

function registrarCobranca(server: McpServer, ctx: ContextoServidor): void {
  registerAppTool(
    server,
    "cobranca_parcelas",
    {
      title: "Cobrança",
      description:
        SO_QUANDO_CHAMADO +
        "Parcelas em aberto: as atrasadas e as que vencem nos próximos N dias, com valor, método e o atleta do " +
        "contrato. Totais em reais.",
      inputSchema: {
        dias: z.number().int().min(1).max(COBRANCA_DIAS_MAX).optional().describe(`Padrão ${COBRANCA_DIAS_PADRAO}`),
      },
      annotations: ANOTACAO_LEITURA,
      _meta: META_TELA,
    },
    ({ dias }) =>
      executar(ctx, "cobranca_parcelas", async () => {
        const hoje = new Date().toISOString().slice(0, 10);
        const limite = new Date(Date.now() + (dias ?? COBRANCA_DIAS_PADRAO) * MS_DIA).toISOString().slice(0, 10);
        const { data, error, count } = await ctx.supabase
          .from("parcelas")
          .select(
            "id, numero_parcela, valor, vencimento, status, metodo, " +
              "contrato:contratos_financeiros(deal_id, deal:deals(atleta:atletas(nome_completo, form_submission_id)))",
            { count: "exact" },
          )
          .is("deleted_at", null)
          .in("status", ["atrasado", "previsto"])
          .lte("vencimento", limite)
          .order("vencimento", { ascending: true })
          .limit(COBRANCA_LIMITE);
        if (error) return falha(`Erro ao ler parcelas: ${error.message}`);
        const parcelas = ((data ?? []) as unknown as ParcelaCobranca[]).map((p) => ({
          id: p.id,
          parcela: p.numero_parcela,
          valor: Number(p.valor),
          vencimento: p.vencimento,
          atrasada: p.status === "atrasado" || p.vencimento < hoje,
          metodo: p.metodo,
          deal_id: p.contrato?.deal_id ?? null,
          lead_id: p.contrato?.deal?.atleta?.form_submission_id ?? null,
          atleta: p.contrato?.deal?.atleta?.nome_completo ?? null,
        }));
        const soma = (lista: typeof parcelas) => Math.round(lista.reduce((s, p) => s + p.valor, 0) * 100) / 100;
        const atrasadas = parcelas.filter((p) => p.atrasada);
        const aVencer = parcelas.filter((p) => !p.atrasada);
        return ok({
          ate: limite,
          total_parcelas: count ?? parcelas.length,
          lista_truncada: (count ?? 0) > parcelas.length,
          total_atrasado: soma(atrasadas),
          total_a_vencer: soma(aVencer),
          parcelas,
        });
      }),
  );
}

function registrarCac(server: McpServer, ctx: ContextoServidor): void {
  registerAppTool(
    server,
    "marketing_cac",
    {
      title: "Marketing e CAC",
      description:
        SO_QUANDO_CHAMADO +
        "Gasto de mídia, leads, clientes e custo de aquisição (por lead, por lead qualificado e por cliente) no " +
        "período, por canal e por mês — os números do /marketing.",
      inputSchema: { periodo: z.enum(PERIODOS_CAC).optional().describe("Padrão 90d") },
      annotations: ANOTACAO_LEITURA,
      _meta: META_TELA,
    },
    ({ periodo }) =>
      executar(ctx, "marketing_cac", async () => {
        const m = await comTokenDoConector(ctx, () => fetchCacMetrics(periodo ?? "90d"));
        return ok({
          periodo: m.period,
          gasto_total: m.gastoTotal,
          leads: m.totalLeads,
          leads_qualificados: m.leadsQualificados,
          clientes: m.clientes,
          cac_por_lead: m.cacLead,
          cac_por_lead_qualificado: m.cacLeadQualificado,
          cac_por_cliente: m.cacCliente,
          ticket_medio: m.ticketMedio,
          por_canal: m.porCanal.slice(0, CANAIS_CAC_MAX),
          por_mes: m.porMes,
          roi_por_canal: m.roiPorCanal.slice(0, CANAIS_CAC_MAX),
        });
      }),
  );
}

// Automações e chatbot ficam FORA do conector, nem leitura (decisão do dono,
// 19/12/2026): os checks deles não saem daqui, e linha de outro check que
// cite automação/chatbot (ex.: job do Scheduler falhando) é cortada.
export const CHECKS_FORA_DO_CONECTOR: ReadonlySet<string> = new Set(["runs_presos", "chatbot_erro"]);
// "automation" cobre o nome do job no Scheduler (automation-engine-job).
const CITA_AUTOMACAO = /automa[cçt]|chatbot/i;
const visivelNoConector = (c: CheckResult) => !CHECKS_FORA_DO_CONECTOR.has(c.id);

const resumirCheck = (c: CheckResult) => ({
  titulo: c.titulo,
  status: c.status,
  resumo: c.resumo,
  detalhes: c.detalhes.filter((linha) => !CITA_AUTOMACAO.test(linha)).slice(0, DETALHES_POR_CHECK),
});

function registrarSaude(server: McpServer, ctx: ContextoServidor): void {
  registerAppTool(
    server,
    "saude_sistema",
    {
      title: "Saúde do sistema",
      description:
        SO_QUANDO_CHAMADO +
        "Os checks da aba Geral do /observabilidade: conexões (WhatsApp/Z-API, Supabase, Gemini, Calendar…) e rotinas " +
        "(entrada de leads, cobrança, sync…), cada um com ok/atenção/crítico, e o funil das últimas 24h. Automações e o " +
        "chatbot ficam fora deste conector.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: true },
      _meta: META_TELA,
    },
    () =>
      executar(ctx, "saude_sistema", async () => {
        const g = await comTokenDoConector(ctx, () => runChecksGeral());
        const conexoes = g.conexoes.filter(visivelNoConector);
        const rotinas = g.fluxos.filter(visivelNoConector);
        const todos = [...conexoes, ...rotinas];
        return ok({
          verificado_em: g.verificadoEm,
          criticos: todos.filter((c) => c.status === "critico").length,
          atencao: todos.filter((c) => c.status === "atencao").length,
          conexoes: conexoes.map(resumirCheck),
          fluxos: rotinas.map(resumirCheck),
          funil_24h: g.funil24h,
        });
      }),
  );
}

export function registrarLeiturasGestao(server: McpServer, ctx: ContextoServidor): void {
  registrarPainel(server, ctx);
  registrarCobranca(server, ctx);
  registrarCac(server, ctx);
  registrarSaude(server, ctx);
}
