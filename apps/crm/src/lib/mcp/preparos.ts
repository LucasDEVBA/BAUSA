import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { isDealStage, orderedDealStages } from "@/lib/etapas-deal";
import { isRetrocessoEtapa } from "@/lib/etapas-ordem";
import { labelEtapa } from "@/lib/move-deal-result";

import {
  ANOTACAO_LEITURA,
  carregarConfigEtapas,
  executar,
  falha,
  MOTIVOS_PERDA,
  novaChaveQuadro,
  ok,
  SO_QUANDO_CHAMADO,
  VALORES_MOTIVO_PERDA,
  type ContextoServidor,
  type ResultadoFerramenta,
} from "./comum";
import { META_TELA } from "./tela";

// ════════════════════════════════════════════════════════════════════════
// PREPARAR ação pelo chat: a pessoa pede em texto ("aprova o Pedro", "move
// o deal da Júlia para proposta", "cria uma tarefa…") e o Claude abre um
// QUADRO DE CONFIRMAÇÃO na conversa, já preenchido.
//
// Estas ferramentas NÃO executam nada (guard: tests/mcp-engine-invariants):
// só leem com o token do usuário (RLS), conferem o pedido e devolvem o que o
// quadro mostra. A ação acontece só no clique "Confirmar" do quadro, pelas
// ferramentas SÓ-DA-TELA de acoes.ts — com token da tela, cliente claude.ai,
// chave de /automacoes, limites e idempotência de sempre.
// ════════════════════════════════════════════════════════════════════════

const MOTIVO_MAX = 500;
const TITULO_TAREFA_MIN = 3;
const TITULO_TAREFA_MAX = 200;
const DESCRICAO_TAREFA_MAX = 2000;
const RESUMO_IA_MAX = 600;
const NAO_EXECUTA = "Nada acontece até a pessoa clicar Confirmar no quadro — não diga que a ação foi feita antes disso.";

// Texto do efeito sem prometer envio: aprovarLead aplica as regras de sempre
// (reunião já marcada, timing, reabertura) e o aviso real aparece após o clique.
const EFEITO_DECISAO = {
  aprovar: "Entra no pipeline e na régua de mensagens automáticas, com as regras de sempre do Engine.",
  aprovar_sem_mensagem: "Entra no pipeline, sem mensagem automática para a família.",
  reprovar: "Fica fora do pipeline e não recebe mensagens.",
} as const;
type Decisao = keyof typeof EFEITO_DECISAO;

interface DealComAtleta {
  id: string;
  etapa: string;
  atleta: { nome_completo: string | null; form_submission_id: string | null } | null;
}

/** Alvo de etapa/tarefa: deal (pode faltar quando o lead ainda não tem deal) + atleta. */
interface AlvoDeal {
  dealId: string | null;
  leadId: string | null;
  atleta: string | null;
  etapa: string | null;
}

const truncar = (texto: string | null, max: number): string | null =>
  texto && texto.length > max ? `${texto.slice(0, max)}…` : texto;

/** Deal pelo id OU pelo lead (deal ativo mais recente — mesma regra da busca). */
async function localizarDeal(
  ctx: ContextoServidor,
  dealId: string | undefined,
  leadId: string | undefined,
): Promise<AlvoDeal | ResultadoFerramenta> {
  if (dealId) {
    const { data, error } = await ctx.supabase
      .from("deals")
      .select("id, etapa, atleta:atletas(nome_completo, form_submission_id)")
      .eq("id", dealId)
      .is("deleted_at", null)
      .maybeSingle();
    if (error) return falha(`Erro ao ler o deal: ${error.message}`);
    if (!data) return falha("Deal não encontrado (excluído?).");
    const deal = data as unknown as DealComAtleta;
    return { dealId: deal.id, leadId: deal.atleta?.form_submission_id ?? null, atleta: deal.atleta?.nome_completo ?? null, etapa: deal.etapa };
  }
  if (!leadId) return falha("Informe `deal_id` ou `lead_id`.");
  const { data, error } = await ctx.supabase
    .from("vw_cadastros_situacao")
    .select("id, athlete_name, deal_id, deal_etapa")
    .eq("id", leadId)
    .maybeSingle();
  if (error) return falha(`Erro ao ler o lead: ${error.message}`);
  if (!data) return falha("Cadastro não encontrado (excluído?).");
  const lead = data as { id: string; athlete_name: string | null; deal_id: string | null; deal_etapa: string | null };
  return { dealId: lead.deal_id, leadId: lead.id, atleta: lead.athlete_name, etapa: lead.deal_etapa };
}

const SEM_DEAL = "Este lead ainda não tem deal no pipeline (aprovação pendente ou reprovado).";

const ehFalha = (v: AlvoDeal | ResultadoFerramenta): v is ResultadoFerramenta => "content" in v;

function registrarPrepararDecisao(server: McpServer, ctx: ContextoServidor): void {
  registerAppTool(
    server,
    "preparar_decisao_lead",
    {
      title: "Preparar decisão da fila",
      description:
        SO_QUANDO_CHAMADO +
        "Quando a pessoa pede ao Easy Control para aprovar ou reprovar um lead da fila de aprovação: abre na conversa o quadro de " +
        "confirmação já preenchido. `aprovar` põe o lead no pipeline e na régua de mensagens automáticas (regras de " +
        "sempre do Engine); `aprovar_sem_mensagem` põe no pipeline sem mensagem automática. " +
        `${NAO_EXECUTA} Recebe o id de \`fila_aprovacao\` ou \`buscar_leads\`.`,
      inputSchema: {
        lead_id: z.uuid().describe("id do cadastro (form_submissions.id)"),
        decisao: z.enum(["aprovar", "aprovar_sem_mensagem", "reprovar"]),
        motivo: z.string().trim().max(MOTIVO_MAX).optional().describe("Motivo da reprovação (opcional)"),
      },
      annotations: ANOTACAO_LEITURA,
      _meta: META_TELA,
    },
    ({ lead_id, decisao, motivo }) =>
      executar(ctx, "preparar_decisao_lead", async () => {
        const { data, error } = await ctx.supabase
          .from("form_submissions")
          .select(
            "id, athlete_name, guardian_name, guardian_profession, investment_range, qualification_classification, " +
              "qualification_reason, score_financeiro, aprovacao_status",
          )
          .eq("id", lead_id)
          .is("deleted_at", null)
          .maybeSingle();
        if (error) return falha(`Erro ao ler o cadastro: ${error.message}`);
        if (!data) return falha("Cadastro não encontrado (excluído?).");
        const lead = data as unknown as Record<string, string | number | null>;
        // Mesma pré-condição de aprovarLead/reprovarLead: só decide quem está pendente.
        if (lead.aprovacao_status !== "pendente") {
          return falha(`Este lead não está na fila de aprovação (situação: ${lead.aprovacao_status ?? "sem decisão pendente"}). Nada a confirmar.`);
        }
        const escolha = decisao as Decisao;
        return ok({
          lead_id,
          decisao: escolha,
          efeito: EFEITO_DECISAO[escolha],
          motivo: escolha === "reprovar" ? (motivo ?? null) : null,
          atleta: lead.athlete_name,
          responsavel: lead.guardian_name,
          profissao: lead.guardian_profession,
          faixa: lead.investment_range,
          classe_ia: lead.qualification_classification,
          score_financeiro: lead.score_financeiro,
          motivo_ia: truncar(typeof lead.qualification_reason === "string" ? lead.qualification_reason : null, RESUMO_IA_MAX),
          confirmado: false,
          preparado_em: new Date().toISOString(),
          chave_quadro: novaChaveQuadro(),
          aviso: NAO_EXECUTA,
        });
      }),
  );
}

function registrarPrepararEtapa(server: McpServer, ctx: ContextoServidor): void {
  registerAppTool(
    server,
    "preparar_mudanca_etapa",
    {
      title: "Preparar mudança de etapa",
      description:
        SO_QUANDO_CHAMADO +
        "Quando a pessoa pede ao Easy Control para mover um deal no pipeline: abre na conversa o quadro de confirmação já preenchido. " +
        "Aceita `deal_id` (de `listar_deals`) ou `lead_id` (de `buscar_leads`/`dossie_lead`). Voltar etapa pede `motivo`; " +
        `ir para \`perdido\` pede \`motivo_perda\` e \`detalhe_perda\` — a pessoa completa no quadro se faltar. ${NAO_EXECUTA}`,
      inputSchema: {
        deal_id: z.uuid().optional(),
        lead_id: z.uuid().optional(),
        nova_etapa: z.string().trim().min(1).max(60).describe("Chave da etapa (ex.: proposta_enviada)"),
        motivo: z.string().trim().max(MOTIVO_MAX).optional(),
        motivo_perda: z.enum(VALORES_MOTIVO_PERDA).optional(),
        detalhe_perda: z.string().trim().max(MOTIVO_MAX).optional(),
      },
      annotations: ANOTACAO_LEITURA,
      _meta: META_TELA,
    },
    ({ deal_id, lead_id, nova_etapa, motivo, motivo_perda, detalhe_perda }) =>
      executar(ctx, "preparar_mudanca_etapa", async () => {
        const config = await carregarConfigEtapas(ctx);
        const etapas = orderedDealStages(config)
          .filter((e) => !config[e].oculta)
          .map((e) => ({ etapa: e, nome: labelEtapa(e, config) }));
        if (!isDealStage(nova_etapa)) {
          return falha(`Etapa desconhecida: ${nova_etapa}. Etapas: ${etapas.map((e) => `${e.etapa} (${e.nome})`).join(", ")}.`);
        }
        const alvo = await localizarDeal(ctx, deal_id, lead_id);
        if (ehFalha(alvo)) return alvo;
        if (!alvo.dealId || !alvo.etapa) return falha(SEM_DEAL);
        if (alvo.etapa === nova_etapa) return falha(`O deal já está em "${labelEtapa(nova_etapa, config)}".`);
        const perdido = nova_etapa === "perdido";
        return ok({
          deal_id: alvo.dealId,
          lead_id: alvo.leadId,
          atleta: alvo.atleta,
          etapa_atual: alvo.etapa,
          nome_etapa_atual: labelEtapa(alvo.etapa, config),
          nova_etapa,
          nome_nova_etapa: labelEtapa(nova_etapa, config),
          retrocesso: isRetrocessoEtapa(alvo.etapa, nova_etapa, config),
          // Por etapa: se a pessoa trocar o destino no quadro, ele sabe se vira retrocesso.
          retrocesso_por_etapa: Object.fromEntries(etapas.map((e) => [e.etapa, isRetrocessoEtapa(alvo.etapa ?? "", e.etapa, config)])),
          motivo: motivo ?? null,
          motivo_perda: perdido ? (motivo_perda ?? null) : null,
          detalhe_perda: perdido ? (detalhe_perda ?? null) : null,
          etapas,
          motivos_perda: MOTIVOS_PERDA,
          confirmado: false,
          preparado_em: new Date().toISOString(),
          chave_quadro: novaChaveQuadro(),
          aviso: NAO_EXECUTA,
        });
      }),
  );
}

function registrarPrepararTarefa(server: McpServer, ctx: ContextoServidor): void {
  registerAppTool(
    server,
    "preparar_tarefa",
    {
      title: "Preparar tarefa",
      description:
        SO_QUANDO_CHAMADO +
        "Quando a pessoa pede ao Easy Control para criar uma tarefa (para ela mesma): abre na conversa o quadro de confirmação já " +
        "preenchido. Com `lead_id` ou `deal_id`, a tarefa fica ligada ao deal do atleta. Prazo em ISO 8601 com fuso " +
        `(ex.: 2026-12-20T09:00:00-03:00). ${NAO_EXECUTA}`,
      inputSchema: {
        titulo: z.string().trim().min(TITULO_TAREFA_MIN).max(TITULO_TAREFA_MAX),
        prazo: z.iso.datetime({ offset: true }),
        prioridade: z.enum(["critica", "alta", "media", "baixa"]).optional(),
        descricao: z.string().trim().max(DESCRICAO_TAREFA_MAX).optional(),
        lead_id: z.uuid().optional(),
        deal_id: z.uuid().optional(),
      },
      annotations: ANOTACAO_LEITURA,
      _meta: META_TELA,
    },
    ({ titulo, prazo, prioridade, descricao, lead_id, deal_id }) =>
      executar(ctx, "preparar_tarefa", async () => {
        let alvo: AlvoDeal | null = null;
        if (deal_id || lead_id) {
          const r = await localizarDeal(ctx, deal_id, lead_id);
          if (ehFalha(r)) return r;
          alvo = r;
        }
        return ok({
          titulo,
          prazo,
          prioridade: prioridade ?? "media",
          descricao: descricao ?? null,
          deal_id: alvo?.dealId ?? null,
          lead_id: alvo?.leadId ?? null,
          atleta: alvo?.atleta ?? null,
          // Lead sem deal ainda pode ter tarefa — só não fica ligada a um deal.
          sem_deal: Boolean(alvo && !alvo.dealId),
          confirmado: false,
          preparado_em: new Date().toISOString(),
          chave_quadro: novaChaveQuadro(),
          aviso: NAO_EXECUTA,
        });
      }),
  );
}

export function registrarPreparos(server: McpServer, ctx: ContextoServidor): void {
  registrarPrepararDecisao(server, ctx);
  registrarPrepararEtapa(server, ctx);
  registrarPrepararTarefa(server, ctx);
}
