import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { criarTarefa } from "@/lib/actions/automacoes";
import { moverDeal } from "@/lib/actions/deals";
import { aprovarLead, reprovarLead } from "@/lib/actions/leads";
import { enviarMensagemDireta } from "@/lib/actions/mensagem-direta";
import { isDealStage, orderedDealStages } from "@/lib/etapas-deal";
import { labelEtapa } from "@/lib/move-deal-result";
import { createAdminClient, hasServiceKey } from "@/lib/supabase-admin";

import {
  carregarConfigEtapas,
  etapaAtualDoDeal,
  executar,
  falha,
  MOTIVOS_PERDA,
  ok,
  sha256Hex,
  VALORES_MOTIVO_PERDA,
  type ContextoServidor,
  type ResultadoFerramenta,
} from "./comum";
import { conteudoPorLead, equivalentesDoQuadro } from "./contato-envio";
import { LINK_AGENDAMENTO } from "./leituras-operacao";
import { JANELA_DUPLICATA_MS, LIMITE_ACOES_HORA, LIMITE_ENVIOS_AVULSOS_HORA, LIMITE_ENVIOS_HORA } from "./limites";
import { clienteDesenhaTelas } from "./redirect-consentimento";
import { executarComoUsuario, SessaoDelegadaErro } from "./sessao-delegada";
import { META_SO_TELA } from "./tela";
import { emitirTokenTela, META_TOKEN_TELA, validarTokenTela, VALIDADE_TOKEN_TELA_MS } from "./token-tela";

// ════════════════════════════════════════════════════════════════════════
// AÇÕES das telas do Engine no Claude (v2 do conector).
//
// Regras (guard: tests/mcp-engine-invariants.test.js):
//   • Toda ação é ferramenta SÓ-DA-TELA (visibility ["app"]): o Claude não a
//     lista para o modelo — quem dispara é o clique humano na tela.
//   • Só clientes que desenham telas (claude.ai/claude.com) agem; Claude Code
//     e outros clientes de loopback ficam só na leitura.
//   • Token da tela (HMAC, 30 min, preso a usuário + client) obrigatório —
//     entregue só no `_meta` (o modelo não o lê nem se alguma superfície
//     listar estas ferramentas para ele).
//   • Chave em /automacoes (sistema_automacoes_ativas.conector_claude_acoes):
//     desligada = nenhuma ação; erro ao ler = desligada (fail-closed).
//   • mcp_acoes: idempotência (duplo clique não executa 2x), limite por hora
//     e anti-duplicata de mensagem; trilha de cada clique.
//   • A ação em si é a server action de SEMPRE (mesmas regras, RLS e
//     auditoria), executada com uma sessão normal e curta do usuário.
// ════════════════════════════════════════════════════════════════════════

export const ACOES_SO_TELA = [
  "abrir_sessao_tela",
  "acao_enviar_mensagem",
  "acao_aprovar_lead",
  "acao_reprovar_lead",
  "acao_mover_deal",
  "acao_criar_tarefa",
] as const;

type NomeAcao =
  | "enviar_whatsapp"
  | "enviar_email"
  | "aprovar_lead"
  | "aprovar_lead_sem_mensagem"
  | "reprovar_lead"
  | "mover_deal"
  | "criar_tarefa";

const ACOES_ENVIO = new Set<NomeAcao>(["enviar_whatsapp", "enviar_email"]);
const JANELA_HORA_MS = 60 * 60_000;
const ERRO_MAX = 500;
const MENSAGEM_MIN = 5;
const MENSAGEM_MAX = 2000;
const ASSUNTO_MAX = 150;
const MOTIVO_MAX = 500;
const DETALHE_PERDA_MIN = 3;
const TITULO_TAREFA_MAX = 200;
const DESCRICAO_TAREFA_MAX = 2000;
/** Prefixo em mcp_acoes.erro: a tentativa parou ANTES de agir, então não conta como envio. */
const MARCA_NAO_SAIU = "[não executada] ";

export type ResultadoAcao =
  | { ok: true; mensagem: string; dados?: Record<string, unknown> }
  /** naoSaiu: certeza de que nada foi feito (ausente = pode ter saído). */
  | { ok: false; mensagem: string; naoSaiu?: boolean };

export interface PedidoRegistrado {
  acao: NomeAcao;
  /** null = destino fora do cadastro (só o conector de envio usa). */
  alvoId: string | null;
  idempotencia: string;
  conteudo: unknown;
  /** O mesmo envio descrito como o outro caminho o registraria (anti-duplicata). */
  equivalentes?: () => Promise<unknown[]>;
}

interface PedidoAcao extends PedidoRegistrado {
  token: string;
}

/** O que muda entre os dois conectores que executam ações. */
interface RegrasExecucao {
  /** Chave em sistema_automacoes_ativas que desliga este caminho. */
  toggle: string;
  msgDesligada: string;
  msgCliente: string;
  /** Fim da frase quando a MESMA intenção já falhou antes. */
  aposFalha: string;
  /**
   * Quem chama é o modelo: a chave é derivada do conteúdo (não de um clique),
   * então o que não saiu libera a chave, e a 1ª falha já avisa da dúvida.
   */
  chamadaPeloModelo: boolean;
}

const camposComuns = {
  token: z.string().min(20).max(2000).describe("Token da tela (abrir_sessao_tela)"),
  idempotencia: z.uuid().describe("Gerado pela tela a cada intenção de clique"),
};

// destructiveHint: true nas que mudam o rumo do lead ou falam com a família —
// host que (por engano) as mostrasse ao modelo pediria confirmação.
const ANOTACAO_ACAO = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const ANOTACAO_ACAO_SENSIVEL = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false } as const;
const ANOTACAO_ENVIO = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true } as const;
const CHAVE_ATIVAS = "sistema_automacoes_ativas";
const TOGGLE_ACOES = "conector_claude_acoes";
const MSG_DESLIGADAS = "Ações pelo Claude desligadas em Automações → Sistema → Conector do Claude.";

const MSG_SO_TELAS = "Ações só pelas telas do Claude (claude.ai ou app). Esta conexão é só de leitura.";

const REGRAS_TELA: RegrasExecucao = {
  toggle: TOGGLE_ACOES,
  msgDesligada: MSG_DESLIGADAS,
  msgCliente: MSG_SO_TELAS,
  aposFalha: "Clique de novo para tentar outra vez.",
  chamadaPeloModelo: false,
};

/** Conector de envio (/easy-whatsapp, /easy-email): chave própria, sem depender da das telas. */
export const REGRAS_ENVIO_DIRETO: RegrasExecucao = {
  toggle: "conector_claude_envio",
  msgDesligada: "Envio pelo chat desligado em Automações → Sistema → Conector de envio do Claude.",
  msgCliente: "O envio só funciona pelo Claude web ou app (claude.ai).",
  aposFalha: "Pode ter chegado mesmo assim: confira antes de reenviar e não repita sem a pessoa pedir.",
  chamadaPeloModelo: true,
};

/** O cliente OAuth desta conexão desenha as telas (claude.ai/claude.com)? */
async function clientePodeAgir(admin: SupabaseClient, clientId: string): Promise<boolean> {
  const { data, error } = await admin.auth.admin.oauth.getClient(clientId);
  if (error || !data) {
    console.warn({ level: "warn", action: "mcp_acao_cliente", clientId, message: error?.message ?? "cliente não encontrado" });
    return false;
  }
  return clienteDesenhaTelas(data.redirect_uris);
}

/** Chave de /automacoes. Ausente = ligada (padrão dos toggles); erro ao ler = DESLIGADA. */
async function acoesLigadas(admin: SupabaseClient, toggle: string): Promise<boolean> {
  const { data, error } = await admin.from("configuracoes_sistema").select("valor").eq("chave", CHAVE_ATIVAS).maybeSingle();
  if (error) {
    console.warn({ level: "warn", action: "mcp_acao_chave", message: error.message });
    return false;
  }
  const valor = (data?.valor ?? {}) as Record<string, unknown>;
  return valor[toggle] !== false;
}

interface LinhaRecente {
  id: string;
  acao: NomeAcao;
  alvo_id: string | null;
  payload_hash: string;
  status: string;
  erro: string | null;
  created_at: string;
}

const hashDe = (acao: NomeAcao, conteudo: unknown): string => sha256Hex(JSON.stringify({ acao, conteudo }));

/**
 * Sem `propriaId`: conferência antes de registrar. Com ele (linha já gravada):
 * conta só o que veio ANTES na ordem do banco — chamadas em paralelo passam
 * juntas pela 1ª conferência e é aqui que a excedente ou repetida para.
 */
async function verificarLimites(
  admin: SupabaseClient,
  ctx: ContextoServidor,
  pedido: PedidoRegistrado,
  hashes: ReadonlySet<string>,
  propriaId?: string,
): Promise<string | null> {
  const desde = new Date(Date.now() - JANELA_HORA_MS).toISOString();
  const { data, error } = await admin
    .from("mcp_acoes")
    .select("id, acao, alvo_id, payload_hash, status, erro, created_at")
    .eq("usuario_id", ctx.usuarioId)
    .gte("created_at", desde)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true });
  if (error) return `Não foi possível conferir o limite de ações: ${error.message}`;
  const linhas = (data ?? []) as LinhaRecente[];
  const fim = propriaId ? linhas.findIndex((l) => l.id === propriaId) : linhas.length;
  if (fim < 0) return "Não foi possível conferir o limite de ações.";
  const recentes = linhas.slice(0, fim);
  if (recentes.length >= LIMITE_ACOES_HORA) return `Limite de ${LIMITE_ACOES_HORA} ações por hora pelo Claude atingido.`;
  if (!ACOES_ENVIO.has(pedido.acao)) return null;
  const envios = recentes.filter((r) => ACOES_ENVIO.has(r.acao) && !r.erro?.startsWith(MARCA_NAO_SAIU));
  if (envios.length >= LIMITE_ENVIOS_HORA) {
    return `Limite de ${LIMITE_ENVIOS_HORA} mensagens por hora pelo Claude atingido. Use o Engine para envios em volume.`;
  }
  const avulso = pedido.alvoId === null;
  if (avulso && envios.filter((r) => r.alvo_id === null).length >= LIMITE_ENVIOS_AVULSOS_HORA) {
    return `Limite de ${LIMITE_ENVIOS_AVULSOS_HORA} mensagens por hora para contatos fora do cadastro atingido.`;
  }
  const quem = avulso ? "contato" : "lead";
  const corte = Date.now() - JANELA_DUPLICATA_MS;
  // O destino está DENTRO do hash (lead ou endereço): comparar alvo_id aqui
  // deixaria passar o mesmo contato alcançado pelo nome e depois pelo número.
  const igual = envios.find((r) => hashes.has(r.payload_hash) && new Date(r.created_at).getTime() >= corte);
  if (!igual) return null;
  if (igual.status === "executando") return `Esta mesma mensagem para este ${quem} ainda está sendo enviada. Aguarde.`;
  // Erro também conta: timeout da CF pode ter entregue mesmo assim — reenvio
  // imediato arriscaria a família receber 2x.
  if (igual.status === "erro") {
    return `Uma tentativa igual para este ${quem} falhou há menos de 2 minutos e pode ter chegado mesmo assim. Confira a conversa; para reenviar, aguarde 2 minutos ou ajuste o texto.`;
  }
  return `Esta mesma mensagem acabou de ser enviada para este ${quem}.`;
}

const semMarca = (erro: string | null): string | null =>
  erro?.startsWith(MARCA_NAO_SAIU) ? erro.slice(MARCA_NAO_SAIU.length) : erro;

async function jaRegistrada(admin: SupabaseClient, ctx: ContextoServidor, pedido: PedidoRegistrado): Promise<boolean> {
  const { data, error } = await admin
    .from("mcp_acoes")
    .select("id")
    .eq("usuario_id", ctx.usuarioId)
    .eq("idempotencia", pedido.idempotencia)
    .maybeSingle();
  // Erro de leitura: segue; o UNIQUE no insert continua barrando a repetição.
  if (error) console.warn({ level: "warn", action: "mcp_acao_idempotencia", usuarioId: ctx.usuarioId, message: error.message });
  return Boolean(data);
}

async function respostaRepetida(
  admin: SupabaseClient,
  ctx: ContextoServidor,
  pedido: PedidoRegistrado,
  hash: string,
  aposFalha: string,
) {
  const { data, error } = await admin
    .from("mcp_acoes")
    .select("payload_hash, status, erro")
    .eq("usuario_id", ctx.usuarioId)
    .eq("idempotencia", pedido.idempotencia)
    .maybeSingle();
  if (error || !data) return falha("Não foi possível conferir uma tentativa anterior desta ação.");
  // O hash cobre ação + conteúdo: mesma chave com outro conteúdo = outra ação.
  if (data.payload_hash !== hash) {
    return falha("Este quadro já foi usado para outra ação — nada foi feito de novo. Para outra ação, peça ao Claude um quadro novo.");
  }
  if (data.status === "ok") return ok({ ok: true, repetida: true, mensagem: "Esta ação já tinha sido feita." });
  if (data.status === "executando") return falha("Esta ação ainda está em andamento. Aguarde alguns segundos.");
  return falha(`A tentativa anterior falhou: ${semMarca(data.erro) ?? "erro"}. ${aposFalha}`);
}

async function executarAcao(
  ctx: ContextoServidor,
  pedido: PedidoAcao,
  fn: () => Promise<ResultadoAcao>,
): Promise<ResultadoFerramenta> {
  const token = validarTokenTela(pedido.token, ctx.usuarioId, ctx.clientId);
  if (!token.ok) return falha("A sessão da tela expirou. Peça ao Claude para abrir a tela de novo.");
  return executarRegistrada(ctx, pedido, REGRAS_TELA, fn);
}

/**
 * Núcleo comum aos dois conectores que agem: cliente claude.ai, chave de
 * liga/desliga, idempotência, limites, trilha em mcp_acoes e sessão delegada.
 * Quem chama responde pela intenção humana: as telas exigem o token do quadro
 * (executarAcao); o conector de envio depende do comando no chat (envio.ts).
 */
export async function executarRegistrada(
  ctx: ContextoServidor,
  pedido: PedidoRegistrado,
  regras: RegrasExecucao,
  fn: () => Promise<ResultadoAcao>,
): Promise<ResultadoFerramenta> {
  if (!hasServiceKey()) return falha("Ações indisponíveis: Engine sem SUPABASE_SERVICE_KEY.");
  const admin = createAdminClient();
  if (!(await clientePodeAgir(admin, ctx.clientId))) {
    return falha(regras.msgCliente);
  }
  if (!(await acoesLigadas(admin, regras.toggle))) return falha(regras.msgDesligada);

  const hash = hashDe(pedido.acao, pedido.conteudo);
  // Repetição da MESMA intenção (duplo clique, retry da rede) responde antes
  // dos limites: senão o anti-duplicata trataria o 2º clique como envio novo.
  if (await jaRegistrada(admin, ctx, pedido)) return respostaRepetida(admin, ctx, pedido, hash, regras.aposFalha);
  const equivalentes = (await pedido.equivalentes?.()) ?? [];
  const hashes = new Set([hash, ...equivalentes.map((c) => hashDe(pedido.acao, c))]);
  const bloqueio = await verificarLimites(admin, ctx, pedido, hashes);
  if (bloqueio) return falha(bloqueio);

  const registro = await admin
    .from("mcp_acoes")
    .insert({
      usuario_id: ctx.usuarioId,
      client_id: ctx.clientId,
      acao: pedido.acao,
      alvo_id: pedido.alvoId,
      idempotencia: pedido.idempotencia,
      payload_hash: hash,
    })
    .select("id")
    .single();
  if (registro.error?.code === "23505") return respostaRepetida(admin, ctx, pedido, hash, regras.aposFalha);
  if (registro.error || !registro.data) return falha(`Não foi possível registrar a ação: ${registro.error?.message ?? "sem id"}`);

  const excedente = ACOES_ENVIO.has(pedido.acao) ? await verificarLimites(admin, ctx, pedido, hashes, registro.data.id) : null;
  const resultado: ResultadoAcao = excedente
    ? { ok: false, mensagem: excedente, naoSaiu: true }
    : await rodarAcao(ctx, pedido, fn);
  await finalizarRegistro(admin, registro.data.id, resultado, regras);
  console.log({
    level: resultado.ok ? "info" : "warn",
    action: "mcp_acao",
    acao: pedido.acao,
    acaoId: registro.data.id,
    usuarioId: ctx.usuarioId,
    clientId: ctx.clientId,
    ok: resultado.ok,
  });
  if (resultado.ok) return ok({ ok: true, mensagem: resultado.mensagem, ...(resultado.dados ?? {}) });
  const emDuvida = regras.chamadaPeloModelo && !resultado.naoSaiu;
  return falha(emDuvida ? `${resultado.mensagem} ${regras.aposFalha}` : resultado.mensagem);
}

async function rodarAcao(ctx: ContextoServidor, pedido: PedidoRegistrado, fn: () => Promise<ResultadoAcao>): Promise<ResultadoAcao> {
  try {
    return await executarComoUsuario(ctx.usuarioId, fn);
  } catch (e) {
    console.error({ level: "error", action: "mcp_acao_excecao", acao: pedido.acao, usuarioId: ctx.usuarioId, message: e instanceof Error ? e.message : String(e) });
    // A sessão é aberta antes de `fn`: se ela falhou, a ação nem começou.
    if (e instanceof SessaoDelegadaErro) return { ok: false, mensagem: e.message, naoSaiu: true };
    return { ok: false, mensagem: "Erro inesperado ao executar a ação." };
  }
}

async function finalizarRegistro(admin: SupabaseClient, id: string, resultado: ResultadoAcao, regras: RegrasExecucao): Promise<void> {
  const naoSaiu = !resultado.ok && resultado.naoSaiu === true;
  const erro = resultado.ok ? null : `${naoSaiu ? MARCA_NAO_SAIU : ""}${resultado.mensagem}`.slice(0, ERRO_MAX);
  const { error } = await admin
    .from("mcp_acoes")
    .update({
      status: resultado.ok ? "ok" : "erro",
      erro,
      finalizado_em: new Date().toISOString(),
      ...(naoSaiu && regras.chamadaPeloModelo ? { idempotencia: crypto.randomUUID() } : {}),
    })
    .eq("id", id);
  if (error) console.error({ level: "error", action: "mcp_acao_finalizar", acaoId: id, message: error.message });
}

function registrarSessaoTela(server: McpServer, ctx: ContextoServidor): void {
  registerAppTool(
    server,
    "abrir_sessao_tela",
    {
      title: "Sessão da tela",
      description: "Uso interno da tela do Engine: habilita os botões de ação desta conexão.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: META_SO_TELA,
    },
    () =>
      executar(ctx, "abrir_sessao_tela", async () => {
        const indisponivel = (motivo: string) => ok({ acoes_disponiveis: false, motivo });
        if (!hasServiceKey()) return indisponivel("Engine sem SUPABASE_SERVICE_KEY.");
        const admin = createAdminClient();
        if (!(await clientePodeAgir(admin, ctx.clientId))) {
          return indisponivel(MSG_SO_TELAS);
        }
        if (!(await acoesLigadas(admin, TOGGLE_ACOES))) return indisponivel(MSG_DESLIGADAS);
        const token = emitirTokenTela(ctx.usuarioId, ctx.clientId);
        if (!token) return indisponivel("Engine sem chave para assinar a sessão da tela.");
        const config = await carregarConfigEtapas(ctx);
        // Token SÓ no _meta: o texto (o que um modelo leria) não o carrega.
        return {
          ...ok({
            acoes_disponiveis: true,
            expira_em: new Date(Date.now() + VALIDADE_TOKEN_TELA_MS).toISOString(),
            etapas: orderedDealStages(config)
              .filter((e) => !config[e].oculta)
              .map((e) => ({ etapa: e, nome: labelEtapa(e, config) })),
            motivos_perda: MOTIVOS_PERDA,
            link_agendamento: LINK_AGENDAMENTO,
          }),
          _meta: { [META_TOKEN_TELA]: token },
        };
      }),
  );
}

function registrarEnvio(server: McpServer, ctx: ContextoServidor): void {
  registerAppTool(
    server,
    "acao_enviar_mensagem",
    {
      title: "Enviar mensagem",
      description: "Botão Enviar do compositor do Engine. Só a tela chama, após o clique humano.",
      inputSchema: {
        ...camposComuns,
        lead_id: z.uuid(),
        canal: z.enum(["whatsapp", "email"]),
        mensagem: z.string().trim().min(MENSAGEM_MIN).max(MENSAGEM_MAX),
        assunto: z.string().trim().max(ASSUNTO_MAX).optional(),
      },
      annotations: ANOTACAO_ENVIO,
      _meta: META_SO_TELA,
    },
    ({ token, idempotencia, lead_id, canal, mensagem, assunto }) =>
      executarAcao(
        ctx,
        {
          acao: canal === "whatsapp" ? "enviar_whatsapp" : "enviar_email",
          alvoId: lead_id,
          idempotencia,
          token,
          conteudo: conteudoPorLead(lead_id, canal, mensagem, assunto),
          equivalentes: () => equivalentesDoQuadro(ctx, lead_id, canal, mensagem, assunto),
        },
        async () => {
          const r = await enviarMensagemDireta({ canal, leadId: lead_id, mensagem, assunto });
          if (!r.success) return { ok: false, mensagem: r.error ?? "Falha no envio." };
          const rotulo = canal === "whatsapp" ? "WhatsApp" : "E-mail";
          // detalhe: "Enviado para X." ou "Enviado, mas o registro em notificações falhou…".
          const falhaRegistro = Boolean(r.detalhe?.includes("falhou"));
          return {
            ok: true,
            mensagem: r.detalhe ? `${rotulo}: ${r.detalhe}` : `${rotulo} enviado.`,
            dados: { detalhe: r.detalhe ?? null, atencao: falhaRegistro },
          };
        },
      ),
  );
}

function registrarDecisaoLead(server: McpServer, ctx: ContextoServidor): void {
  registerAppTool(
    server,
    "acao_aprovar_lead",
    {
      title: "Aprovar lead",
      description: "Botão Aprovar da fila/ficha do Engine. Só a tela chama, após o clique humano.",
      inputSchema: { ...camposComuns, lead_id: z.uuid(), sem_mensagem_automatica: z.boolean() },
      annotations: ANOTACAO_ENVIO,
      _meta: META_SO_TELA,
    },
    ({ token, idempotencia, lead_id, sem_mensagem_automatica }) =>
      executarAcao(
        ctx,
        {
          acao: sem_mensagem_automatica ? "aprovar_lead_sem_mensagem" : "aprovar_lead",
          alvoId: lead_id,
          idempotencia,
          token,
          conteudo: { lead_id, sem_mensagem_automatica },
        },
        async () => {
          const r = await aprovarLead(lead_id, { semMensagemAutomatica: sem_mensagem_automatica });
          if (!r.success) return { ok: false, mensagem: r.error };
          // O aviso da action (o mesmo toast do Engine) diz o que de fato aconteceu
          // com as mensagens — vale mais que o texto padrão.
          const padrao = sem_mensagem_automatica
            ? "Lead aprovado sem mensagem automática."
            : "Lead aprovado — entra no pipeline e na fila de mensagens.";
          const aviso = r.aviso ?? null;
          return {
            ok: true,
            mensagem: aviso ?? padrao,
            dados: { deal_id: r.dealId, aviso, atencao: Boolean(aviso && /ATENÇÃO|falhou/i.test(aviso)) },
          };
        },
      ),
  );

  registerAppTool(
    server,
    "acao_reprovar_lead",
    {
      title: "Reprovar lead",
      description: "Botão Reprovar da fila/ficha do Engine. Só a tela chama, após o clique humano.",
      inputSchema: { ...camposComuns, lead_id: z.uuid(), motivo: z.string().trim().max(MOTIVO_MAX).optional() },
      annotations: ANOTACAO_ACAO_SENSIVEL,
      _meta: META_SO_TELA,
    },
    ({ token, idempotencia, lead_id, motivo }) =>
      executarAcao(
        ctx,
        { acao: "reprovar_lead", alvoId: lead_id, idempotencia, token, conteudo: { lead_id, motivo: motivo ?? null } },
        async () => {
          const r = await reprovarLead(lead_id, motivo || undefined);
          if (!r.success) return { ok: false, mensagem: r.error ?? "Não foi possível reprovar." };
          return { ok: true, mensagem: "Lead reprovado — fica fora do pipeline e sem mensagens." };
        },
      ),
  );
}

function registrarMoverDeal(server: McpServer, ctx: ContextoServidor): void {
  registerAppTool(
    server,
    "acao_mover_deal",
    {
      title: "Mover deal",
      description: "Mudar a etapa de um deal pela tela do Engine. Só a tela chama, após o clique humano.",
      inputSchema: {
        ...camposComuns,
        deal_id: z.uuid(),
        nova_etapa: z.string().trim().max(60),
        motivo: z.string().trim().max(MOTIVO_MAX).optional().describe("Obrigatório ao voltar etapa"),
        motivo_perda: z.enum(VALORES_MOTIVO_PERDA).optional(),
        detalhe_perda: z.string().trim().max(MOTIVO_MAX).optional(),
        etapa_esperada: z.string().trim().max(60).optional().describe("Etapa que o quadro mostrou como atual"),
      },
      annotations: ANOTACAO_ACAO_SENSIVEL,
      _meta: META_SO_TELA,
    },
    ({ token, idempotencia, deal_id, nova_etapa, motivo, motivo_perda, detalhe_perda, etapa_esperada }) =>
      executarAcao(
        ctx,
        {
          acao: "mover_deal",
          alvoId: deal_id,
          idempotencia,
          token,
          conteudo: {
            deal_id,
            nova_etapa,
            motivo: motivo ?? null,
            motivo_perda: motivo_perda ?? null,
            detalhe_perda: detalhe_perda ?? null,
            etapa_esperada: etapa_esperada ?? null,
          },
        },
        async () => {
          if (!isDealStage(nova_etapa)) return { ok: false, mensagem: "Etapa desconhecida." };
          // Quadro preparado minutos antes: se o deal andou (CF de reunião, outra aba),
          // a pessoa confirmou um "de → para" que não existe mais.
          if (etapa_esperada) {
            const agora = await etapaAtualDoDeal(ctx, deal_id);
            if (agora !== etapa_esperada) {
              return { ok: false, mensagem: "O deal mudou de etapa desde que o quadro foi preparado. Peça ao Claude para preparar de novo." };
            }
          }
          const perda =
            nova_etapa === "perdido" && motivo_perda
              ? { motivo_perda, detalhe_perda: detalhe_perda ?? "", pode_reativar: false }
              : undefined;
          if (perda && perda.detalhe_perda.length < DETALHE_PERDA_MIN) {
            return { ok: false, mensagem: "Descreva o motivo da perda (mín. 3 caracteres)." };
          }
          const r = await moverDeal(deal_id, nova_etapa, motivo || undefined, perda);
          if (!r.success) return { ok: false, mensagem: r.error };
          return { ok: true, mensagem: "Deal movido.", dados: { nova_etapa: r.novaEtapa, proxima_acao: r.proximaAcao ?? null } };
        },
      ),
  );
}

function registrarCriarTarefa(server: McpServer, ctx: ContextoServidor): void {
  registerAppTool(
    server,
    "acao_criar_tarefa",
    {
      title: "Criar tarefa",
      description: "Criar tarefa para quem está conectado, pela tela do Engine. Só a tela chama, após o clique humano.",
      inputSchema: {
        ...camposComuns,
        titulo: z.string().trim().min(3).max(TITULO_TAREFA_MAX),
        descricao: z.string().trim().max(DESCRICAO_TAREFA_MAX).optional(),
        prazo: z.iso.datetime({ offset: true }),
        prioridade: z.enum(["critica", "alta", "media", "baixa"]).optional(),
        deal_id: z.uuid().optional(),
      },
      annotations: ANOTACAO_ACAO,
      _meta: META_SO_TELA,
    },
    ({ token, idempotencia, titulo, descricao, prazo, prioridade, deal_id }) =>
      executarAcao(
        ctx,
        {
          acao: "criar_tarefa",
          alvoId: deal_id ?? null,
          idempotencia,
          token,
          conteudo: { titulo, descricao: descricao ?? null, prazo, prioridade: prioridade ?? null, deal_id: deal_id ?? null },
        },
        async () => {
          const r = await criarTarefa({
            titulo,
            descricao,
            responsavel_id: ctx.usuarioId,
            prazo: new Date(prazo).toISOString(),
            prioridade,
            deal_id,
          });
          if (!r.success) return { ok: false, mensagem: r.error ?? "Não foi possível criar a tarefa." };
          return { ok: true, mensagem: "Tarefa criada.", dados: { tarefa_id: r.tarefaId ?? null } };
        },
      ),
  );
}

export function registrarAcoes(server: McpServer, ctx: ContextoServidor): void {
  registrarSessaoTela(server, ctx);
  registrarEnvio(server, ctx);
  registrarDecisaoLead(server, ctx);
  registrarMoverDeal(server, ctx);
  registrarCriarTarefa(server, ctx);
}
