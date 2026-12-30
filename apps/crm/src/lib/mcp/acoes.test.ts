import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  enviarMensagemDireta: vi.fn(),
  aprovarLead: vi.fn(),
  reprovarLead: vi.fn(),
  moverDeal: vi.fn(),
  criarTarefa: vi.fn(),
  executarComoUsuario: vi.fn(),
  admin: null as unknown,
}));
vi.mock("@/lib/actions/mensagem-direta", () => ({ enviarMensagemDireta: m.enviarMensagemDireta }));
vi.mock("@/lib/actions/leads", () => ({ aprovarLead: m.aprovarLead, reprovarLead: m.reprovarLead }));
vi.mock("@/lib/actions/deals", () => ({ moverDeal: m.moverDeal }));
vi.mock("@/lib/actions/automacoes", () => ({ criarTarefa: m.criarTarefa }));
vi.mock("@/lib/supabase-admin", () => ({ hasServiceKey: () => true, createAdminClient: () => m.admin }));
vi.mock("./sessao-delegada", async (original) => ({
  ...(await original<typeof import("./sessao-delegada")>()),
  executarComoUsuario: m.executarComoUsuario,
}));

import { registrarAcoes } from "./acoes";
import { sha256Hex, type ContextoServidor } from "./comum";
import { conteudoPorEndereco } from "./contato-envio";
import { SessaoDelegadaErro } from "./sessao-delegada";
import { emitirTokenTela, validarTokenTela } from "./token-tela";

const LEAD = "7f3a1c2e-4b5d-4e6f-8a9b-0c1d2e3f4a5b";
const CLAUDE_AI = ["https://claude.ai/api/mcp/auth_callback"];
const LOOPBACK = ["http://localhost:54321/callback"];

interface LinhaAcao {
  acao: string;
  alvo_id: string | null;
  payload_hash: string;
  status: string;
  created_at: string;
  erro?: string | null;
}

/** Chave de /automacoes: objeto de sistema_automacoes_ativas ou "erro" (falha de leitura). */
type ChaveAtivas = Record<string, boolean> | "erro";

/** Admin falso: getClient do OAuth + chave de liga/desliga + tabela mcp_acoes em memória (com UNIQUE de idempotência). */
function adminFalso(redirectUris: string[], recentes: LinhaAcao[] = [], ativas: ChaveAtivas = {}) {
  const linhas: (LinhaAcao & { id: string; idempotencia: string; usuario_id: string })[] = [];
  const updates: Record<string, unknown>[] = [];
  const inserts: Record<string, unknown>[] = [];
  const admin = {
    auth: { admin: { oauth: { getClient: vi.fn(async () => ({ data: { redirect_uris: redirectUris }, error: null })) } } },
    from: (tabela: string) => {
      if (tabela === "configuracoes_sistema") {
        const q = {
          select: () => q,
          eq: () => q,
          maybeSingle: async () =>
            ativas === "erro" ? { data: null, error: { message: "falha de rede" } } : { data: { valor: ativas }, error: null },
        };
        return q;
      }
      if (tabela !== "mcp_acoes") throw new Error(`tabela inesperada: ${tabela}`);
      return {
        select: () => {
          const filtros: Record<string, unknown> = {};
          const q = {
            eq: (col: string, v: unknown) => ((filtros[col] = v), q),
            gte: () => q,
            order: () => q,
            maybeSingle: async () => ({ data: linhas.find((l) => l.idempotencia === filtros.idempotencia) ?? null, error: null }),
            then: (ok: (r: unknown) => unknown) => Promise.resolve({ data: [...recentes, ...linhas], error: null }).then(ok),
          };
          return q;
        },
        insert: (row: Record<string, unknown>) => ({
          select: () => ({
            single: async () => {
              inserts.push(row);
              if (linhas.some((l) => l.idempotencia === row.idempotencia)) {
                return { data: null, error: { code: "23505", message: "duplicate key" } };
              }
              const linha = { ...(row as unknown as LinhaAcao & { idempotencia: string; usuario_id: string }), id: `a${linhas.length + 1}`, status: "executando", created_at: new Date().toISOString() };
              linhas.push(linha);
              return { data: { id: linha.id }, error: null };
            },
          }),
        }),
        update: (row: Record<string, unknown>) => ({
          eq: async (_col: string, id: string) => {
            updates.push(row);
            const l = linhas.find((x) => x.id === id);
            if (l) Object.assign(l, row);
            return { error: null };
          },
        }),
      };
    },
  };
  return { admin, linhas, updates, inserts };
}

async function conectar(redirectUris: string[], recentes: LinhaAcao[] = [], ativas: ChaveAtivas = {}, etapaDoDeal?: string, contato?: Record<string, unknown>) {
  const fake = adminFalso(redirectUris, recentes, ativas);
  m.admin = fake.admin;
  const supabase = {
    from: (tabela: string) => {
      const b: Record<string, unknown> = {};
      for (const k of ["select", "eq", "in", "is", "order", "limit", "maybeSingle"]) b[k] = () => b;
      const porTabela: Record<string, unknown> = { deals: etapaDoDeal ? { etapa: etapaDoDeal } : null, form_submissions: contato ?? null };
      const data = tabela in porTabela ? porTabela[tabela] : [];
      b.then = (ok: (r: unknown) => unknown) => Promise.resolve({ data, error: null }).then(ok);
      return b;
    },
  };
  const ctx = { supabase, usuarioId: "u1", clientId: "c1", origem: "https://engine.teste" } as unknown as ContextoServidor;
  const server = new McpServer({ name: "t", version: "1" });
  registrarAcoes(server, ctx);
  const [lado, ladoServidor] = InMemoryTransport.createLinkedPair();
  await server.connect(ladoServidor);
  const client = new Client({ name: "teste", version: "1.0.0" });
  await client.connect(lado);
  return { client, ...fake };
}

const textoDe = (r: unknown) => (r as { content: { text: string }[] }).content[0]?.text ?? "";
const erro = (r: unknown) => (r as { isError?: boolean }).isError === true;
const uuid = () => crypto.randomUUID();

function envio(token: string | null, idempotencia = uuid(), mensagem = "Olá, tudo bem com vocês?") {
  return { name: "acao_enviar_mensagem", arguments: { token: token ?? "x".repeat(40), idempotencia, lead_id: LEAD, canal: "whatsapp", mensagem } };
}

describe("ações das telas do Engine no Claude", () => {
  beforeEach(() => {
    vi.stubEnv("SUPABASE_SERVICE_KEY", "chave-de-teste-nao-real");
    vi.clearAllMocks();
    m.executarComoUsuario.mockImplementation(async (_u: string, fn: () => Promise<unknown>) => fn());
    m.enviarMensagemDireta.mockResolvedValue({ success: true });
    m.criarTarefa.mockResolvedValue({ success: true, tarefaId: "t1" });
  });
  afterEach(() => vi.unstubAllEnvs());

  it("should hand a screen token only to Claude web/desktop clients, and only in _meta", async () => {
    const web = await conectar(CLAUDE_AI);
    const r = await web.client.callTool({ name: "abrir_sessao_tela", arguments: {} });
    const sessao = JSON.parse(textoDe(r));
    expect(sessao.acoes_disponiveis).toBe(true);
    expect(sessao).not.toHaveProperty("token");
    const token = (r._meta as Record<string, unknown>)["bausa/tokenTela"] as string;
    expect(validarTokenTela(token, "u1", "c1")).toEqual({ ok: true });
    expect(textoDe(r)).not.toContain(token);

    const local = await conectar(LOOPBACK);
    const negada = await local.client.callTool({ name: "abrir_sessao_tela", arguments: {} });
    expect(JSON.parse(textoDe(negada))).toMatchObject({ acoes_disponiveis: false });
    expect(negada._meta).not.toHaveProperty("bausa/tokenTela");
  });

  it("should turn every action off with the /automacoes switch, and on a read error", async () => {
    for (const ativas of [{ conector_claude_acoes: false }, "erro"] as const) {
      const { client, inserts } = await conectar(CLAUDE_AI, [], ativas);
      const sessao = await client.callTool({ name: "abrir_sessao_tela", arguments: {} });
      expect(JSON.parse(textoDe(sessao))).toMatchObject({ acoes_disponiveis: false });
      expect(sessao._meta).not.toHaveProperty("bausa/tokenTela");
      const r = await client.callTool(envio(emitirTokenTela("u1", "c1")));
      expect(erro(r)).toBe(true);
      expect(textoDe(r)).toContain("desligadas");
      expect(inserts).toHaveLength(0);
    }
    expect(m.enviarMensagemDireta).not.toHaveBeenCalled();
  });

  it("should refuse an action without a valid screen token before touching anything", async () => {
    const { client, inserts } = await conectar(CLAUDE_AI);
    const r = await client.callTool(envio(null));
    expect(erro(r)).toBe(true);
    expect(textoDe(r)).toContain("sessão da tela expirou");
    expect(inserts).toHaveLength(0);
    expect(m.enviarMensagemDireta).not.toHaveBeenCalled();
  });

  it("should keep loopback clients read-only even with a valid token", async () => {
    const { client, inserts } = await conectar(LOOPBACK);
    const r = await client.callTool(envio(emitirTokenTela("u1", "c1")));
    expect(erro(r)).toBe(true);
    expect(inserts).toHaveLength(0);
    expect(m.enviarMensagemDireta).not.toHaveBeenCalled();
  });

  it("should run the existing Engine action as the user and record the click", async () => {
    const { client, linhas } = await conectar(CLAUDE_AI);
    const r = await client.callTool(envio(emitirTokenTela("u1", "c1")));
    expect(erro(r)).toBe(false);
    expect(m.executarComoUsuario).toHaveBeenCalledWith("u1", expect.any(Function));
    expect(m.enviarMensagemDireta).toHaveBeenCalledWith({ canal: "whatsapp", leadId: LEAD, mensagem: "Olá, tudo bem com vocês?", assunto: undefined });
    expect(linhas).toHaveLength(1);
    expect(linhas[0]).toMatchObject({ usuario_id: "u1", client_id: "c1", acao: "enviar_whatsapp", alvo_id: LEAD, status: "ok" });
  });

  it("should not send twice on a double click (same idempotency key)", async () => {
    const { client } = await conectar(CLAUDE_AI);
    const token = emitirTokenTela("u1", "c1");
    const chave = uuid();
    await client.callTool(envio(token, chave));
    const segunda = await client.callTool(envio(token, chave));
    expect(erro(segunda)).toBe(false);
    expect(JSON.parse(textoDe(segunda))).toMatchObject({ repetida: true });
    expect(m.enviarMensagemDireta).toHaveBeenCalledTimes(1);
  });

  it("should refuse reusing an idempotency key for a different message", async () => {
    const { client } = await conectar(CLAUDE_AI);
    const token = emitirTokenTela("u1", "c1");
    const chave = uuid();
    await client.callTool(envio(token, chave, "Primeira mensagem"));
    const outra = await client.callTool(envio(token, chave, "Outra mensagem diferente"));
    expect(erro(outra)).toBe(true);
    expect(m.enviarMensagemDireta).toHaveBeenCalledTimes(1);
  });

  it("should block the same message to the same lead within 2 minutes", async () => {
    const { client } = await conectar(CLAUDE_AI);
    const token = emitirTokenTela("u1", "c1");
    await client.callTool(envio(token, uuid()));
    const repetida = await client.callTool(envio(token, uuid()));
    expect(erro(repetida)).toBe(true);
    expect(textoDe(repetida)).toContain("acabou de ser enviada");
    expect(m.enviarMensagemDireta).toHaveBeenCalledTimes(1);
  });

  it("should block resending right after a failed attempt (it may have been delivered)", async () => {
    m.enviarMensagemDireta.mockResolvedValueOnce({ success: false, error: "Tempo esgotado." });
    const { client } = await conectar(CLAUDE_AI);
    const token = emitirTokenTela("u1", "c1");
    expect(erro(await client.callTool(envio(token, uuid())))).toBe(true);
    const reenvio = await client.callTool(envio(token, uuid()));
    expect(erro(reenvio)).toBe(true);
    expect(textoDe(reenvio)).toContain("pode ter chegado");
    expect(m.enviarMensagemDireta).toHaveBeenCalledTimes(1);
  });

  it("should block a card whose message just went out through the /easy-whatsapp connector", async () => {
    const contato = { athlete_name: "Ana", guardian_name: "Bia", guardian_whatsapp: "+5571999998888", address_country: "BR" };
    const jaEnviada = {
      acao: "enviar_whatsapp",
      alvo_id: null,
      payload_hash: sha256Hex(JSON.stringify({ acao: "enviar_whatsapp", conteudo: conteudoPorEndereco("whatsapp", "+5571999998888", "Olá, tudo bem com vocês?") })),
      status: "ok",
      created_at: new Date().toISOString(),
    };
    const { client } = await conectar(CLAUDE_AI, [jaEnviada], {}, undefined, contato);
    const r = await client.callTool(envio(emitirTokenTela("u1", "c1")));
    expect(textoDe(r)).toContain("acabou de ser enviada");
    expect(m.enviarMensagemDireta).not.toHaveBeenCalled();
  });

  it("should let the person click again when the session failed before sending", async () => {
    m.executarComoUsuario.mockRejectedValueOnce(new SessaoDelegadaErro("Não foi possível abrir a sessão da ação."));
    const { client, linhas } = await conectar(CLAUDE_AI);
    const token = emitirTokenTela("u1", "c1");
    const chave = uuid();
    expect(textoDe(await client.callTool(envio(token, chave)))).toBe("Não foi possível abrir a sessão da ação.");
    expect(linhas[0]).toMatchObject({ status: "erro", idempotencia: chave });
    expect(textoDe(await client.callTool(envio(token, chave)))).toBe(
      "A tentativa anterior falhou: Não foi possível abrir a sessão da ação.. Clique de novo para tentar outra vez.",
    );
    expect(erro(await client.callTool(envio(token, uuid())))).toBe(false);
    expect(m.enviarMensagemDireta).toHaveBeenCalledTimes(1);
  });

  it("should show the Engine's approval warning instead of the generic text", async () => {
    const aviso = 'ATENÇÃO: o deal está em "Reunião marcada", mas não foi possível bloquear as mensagens automáticas — o convite pode ter saído; confira.';
    m.aprovarLead.mockResolvedValue({ success: true, dealId: "d1", aviso });
    const { client } = await conectar(CLAUDE_AI);
    const r = await client.callTool({
      name: "acao_aprovar_lead",
      arguments: { token: emitirTokenTela("u1", "c1"), idempotencia: uuid(), lead_id: LEAD, sem_mensagem_automatica: true },
    });
    expect(erro(r)).toBe(false);
    expect(JSON.parse(textoDe(r))).toMatchObject({ mensagem: aviso, aviso, atencao: true });
  });

  it("should cap messages per hour but still allow internal actions", async () => {
    const agora = new Date().toISOString();
    const envios = Array.from({ length: 30 }, (_, i) => ({ acao: "enviar_whatsapp", alvo_id: `l${i}`, payload_hash: "0".repeat(64), status: "ok", created_at: agora }));
    const { client } = await conectar(CLAUDE_AI, envios);
    const token = emitirTokenTela("u1", "c1");
    const bloqueada = await client.callTool(envio(token));
    expect(erro(bloqueada)).toBe(true);
    expect(textoDe(bloqueada)).toContain("mensagens por hora");

    const tarefa = await client.callTool({
      name: "acao_criar_tarefa",
      arguments: { token, idempotencia: uuid(), titulo: "Ligar para a família", prazo: "2026-12-18T12:00:00.000Z" },
    });
    expect(erro(tarefa)).toBe(false);
    expect(m.criarTarefa).toHaveBeenCalledWith(expect.objectContaining({ titulo: "Ligar para a família", responsavel_id: "u1" }));
  });

  it("should cap all actions per hour", async () => {
    const agora = new Date().toISOString();
    const cheias = Array.from({ length: 120 }, (_, i) => ({ acao: "criar_tarefa", alvo_id: `d${i}`, payload_hash: "0".repeat(64), status: "ok", created_at: agora }));
    const { client } = await conectar(CLAUDE_AI, cheias);
    const r = await client.callTool({
      name: "acao_criar_tarefa",
      arguments: { token: emitirTokenTela("u1", "c1"), idempotencia: uuid(), titulo: "Tarefa", prazo: "2026-12-18T12:00:00.000Z" },
    });
    expect(erro(r)).toBe(true);
    expect(m.criarTarefa).not.toHaveBeenCalled();
  });

  it("should record the failure when the Engine action refuses", async () => {
    m.aprovarLead.mockResolvedValue({ success: false, error: "Lead já decidido." });
    const { client, linhas } = await conectar(CLAUDE_AI);
    const r = await client.callTool({
      name: "acao_aprovar_lead",
      arguments: { token: emitirTokenTela("u1", "c1"), idempotencia: uuid(), lead_id: LEAD, sem_mensagem_automatica: true },
    });
    expect(erro(r)).toBe(true);
    expect(textoDe(r)).toContain("Lead já decidido.");
    expect(m.aprovarLead).toHaveBeenCalledWith(LEAD, { semMensagemAutomatica: true });
    expect(linhas[0]).toMatchObject({ acao: "aprovar_lead_sem_mensagem", status: "erro", erro: "Lead já decidido." });
  });

  it("should refuse a card's move when the deal changed stage since it was prepared", async () => {
    const { client, linhas } = await conectar(CLAUDE_AI, [], {}, "contrato_assinado");
    const r = await client.callTool({
      name: "acao_mover_deal",
      arguments: { token: emitirTokenTela("u1", "c1"), idempotencia: uuid(), deal_id: LEAD, nova_etapa: "reuniao_marcada", motivo: "remarcou", etapa_esperada: "proposta_enviada" },
    });
    expect(erro(r)).toBe(true);
    expect(textoDe(r)).toContain("mudou de etapa");
    expect(m.moverDeal).not.toHaveBeenCalled();
    expect(linhas[0]).toMatchObject({ acao: "mover_deal", status: "erro" });
  });

  it("should move the deal when it is still in the stage the card showed", async () => {
    m.moverDeal.mockResolvedValue({ success: true, novaEtapa: "proposta_enviada" });
    const { client } = await conectar(CLAUDE_AI, [], {}, "reuniao_marcada");
    const r = await client.callTool({
      name: "acao_mover_deal",
      arguments: { token: emitirTokenTela("u1", "c1"), idempotencia: uuid(), deal_id: LEAD, nova_etapa: "proposta_enviada", etapa_esperada: "reuniao_marcada" },
    });
    expect(erro(r)).toBe(false);
    expect(m.moverDeal).toHaveBeenCalledWith(LEAD, "proposta_enviada", undefined, undefined);
  });

  it("should answer 'already done' when a reopened card is confirmed again with its key", async () => {
    const { client } = await conectar(CLAUDE_AI);
    const chave = uuid();
    const tarefa = { token: emitirTokenTela("u1", "c1"), idempotencia: chave, titulo: "Ligar para a família", prazo: "2026-12-18T12:00:00.000Z" };
    await client.callTool({ name: "acao_criar_tarefa", arguments: tarefa });
    const reaberto = await client.callTool({ name: "acao_criar_tarefa", arguments: { ...tarefa, token: emitirTokenTela("u1", "c1") } });
    expect(JSON.parse(textoDe(reaberto))).toMatchObject({ repetida: true });
    const editado = await client.callTool({ name: "acao_criar_tarefa", arguments: { ...tarefa, titulo: "Outro título" } });
    expect(erro(editado)).toBe(true);
    expect(textoDe(editado)).toContain("nada foi feito de novo");
    expect(m.criarTarefa).toHaveBeenCalledTimes(1);
  });

  it("should require a loss detail before moving a deal to lost", async () => {
    const { client } = await conectar(CLAUDE_AI);
    const r = await client.callTool({
      name: "acao_mover_deal",
      arguments: { token: emitirTokenTela("u1", "c1"), idempotencia: uuid(), deal_id: LEAD, nova_etapa: "perdido", motivo_perda: "financeiro", detalhe_perda: "x" },
    });
    expect(erro(r)).toBe(true);
    expect(m.moverDeal).not.toHaveBeenCalled();
  });
});
