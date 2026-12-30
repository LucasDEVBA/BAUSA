import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  enviarMensagemDireta: vi.fn(),
  enviarWhatsAppAvulso: vi.fn(),
  enviarEmail: vi.fn(),
  executarComoUsuario: vi.fn(),
  admin: null as unknown,
}));
vi.mock("@/lib/actions/mensagem-direta", () => ({
  enviarMensagemDireta: m.enviarMensagemDireta,
  enviarWhatsAppAvulso: m.enviarWhatsAppAvulso,
}));
vi.mock("@/lib/actions/emails", () => ({ enviarEmail: m.enviarEmail }));
vi.mock("@/lib/actions/leads", () => ({ aprovarLead: vi.fn(), reprovarLead: vi.fn() }));
vi.mock("@/lib/actions/deals", () => ({ moverDeal: vi.fn() }));
vi.mock("@/lib/actions/automacoes", () => ({ criarTarefa: vi.fn() }));
vi.mock("@/lib/supabase-admin", () => ({ hasServiceKey: () => true, createAdminClient: () => m.admin }));
vi.mock("./sessao-delegada", async (original) => ({
  ...(await original<typeof import("./sessao-delegada")>()),
  executarComoUsuario: m.executarComoUsuario,
}));

import { type ContextoMcp } from "./auth";
import { ENVIO_DIRETO } from "./capacidades";
import { chaveEnvio, criarServidorEnvio } from "./envio";
import { JANELA_DUPLICATA_MS, LIMITE_ENVIOS_AVULSOS_HORA, LIMITE_ENVIOS_HORA } from "./limites";

const LEAD = "7f3a1c2e-4b5d-4e6f-8a9b-0c1d2e3f4a5b";
const CLAUDE_AI = ["https://claude.ai/api/mcp/auth_callback"];
const LOOPBACK = ["http://localhost:54321/callback"];
const NUMERO = "(71) 99999-8888";

interface Linha {
  id: string;
  acao: string;
  alvo_id: string | null;
  idempotencia: string;
  payload_hash: string;
  status: string;
  created_at: string;
  erro?: string | null;
}

interface Cenario {
  redirectUris?: string[];
  ativas?: Record<string, boolean> | "erro";
  recentes?: Partial<Linha>[];
  tabelas?: Record<string, unknown>;
}

/** Admin falso com mcp_acoes em memória (UNIQUE de idempotência) e a chave de liga/desliga. */
function adminFalso({ redirectUris = CLAUDE_AI, ativas = {}, recentes = [] }: Cenario) {
  const linhas: Linha[] = recentes.map((r, i) => ({
    id: `r${i}`,
    acao: "enviar_whatsapp",
    alvo_id: null,
    idempotencia: crypto.randomUUID(),
    payload_hash: "0".repeat(64),
    status: "ok",
    created_at: new Date().toISOString(),
    ...r,
  }));
  const admin = {
    auth: { admin: { oauth: { getClient: async () => ({ data: { redirect_uris: redirectUris }, error: null }) } } },
    from: (tabela: string) => {
      if (tabela === "configuracoes_sistema") {
        const resposta = ativas === "erro" ? { data: null, error: { message: "rede" } } : { data: { valor: ativas }, error: null };
        const q = { select: () => q, eq: () => q, maybeSingle: async () => resposta };
        return q;
      }
      if (tabela !== "mcp_acoes") throw new Error(`tabela inesperada: ${tabela}`);
      return {
        select: () => {
          const filtros: Record<string, unknown> = {};
          const q = {
            eq: (col: string, v: unknown) => ((filtros[col] = v), q),
            gte: () => q,
            maybeSingle: async () => ({ data: linhas.find((l) => l.idempotencia === filtros.idempotencia) ?? null, error: null }),
            then: (resolver: (r: unknown) => unknown) => Promise.resolve({ data: [...linhas], error: null }).then(resolver),
          };
          return q;
        },
        insert: (row: Partial<Linha>) => ({
          select: () => ({
            single: async () => {
              if (linhas.some((l) => l.idempotencia === row.idempotencia)) return { data: null, error: { code: "23505", message: "dup" } };
              const linha = { ...row, id: `a${linhas.length}`, status: "executando", created_at: new Date().toISOString() } as Linha;
              linhas.push(linha);
              return { data: { id: linha.id }, error: null };
            },
          }),
        }),
        update: (row: Partial<Linha>) => ({
          eq: async (_col: string, id: string) => {
            const l = linhas.find((x) => x.id === id);
            if (l) Object.assign(l, row);
            return { error: null };
          },
        }),
      };
    },
  };
  return { admin, linhas };
}

async function conectar(cenario: Cenario = {}) {
  const fake = adminFalso(cenario);
  m.admin = fake.admin;
  const supabase = {
    from: (tabela: string) => {
      const b: Record<string, unknown> = {};
      for (const k of ["select", "eq", "in", "is", "or", "order", "limit", "maybeSingle"]) b[k] = () => b;
      const data = cenario.tabelas?.[tabela] ?? null;
      b.then = (resolver: (r: unknown) => unknown) =>
        Promise.resolve({ data, error: null, count: Array.isArray(data) ? data.length : null }).then(resolver);
      return b;
    },
  };
  const ctx = { supabase, usuarioId: "u1", clientId: "c1" } as unknown as ContextoMcp;
  const server = criarServidorEnvio(ctx, "https://engine.teste");
  const [lado, ladoServidor] = InMemoryTransport.createLinkedPair();
  await server.connect(ladoServidor);
  const client = new Client({ name: "teste", version: "1.0.0" });
  await client.connect(lado);
  const chamar = async (name: string, args: Record<string, unknown>) => {
    const r = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    return { erro: r.isError === true, texto: r.content[0]?.text ?? "" };
  };
  return { client, chamar, linhas: fake.linhas };
}

describe("conector de envio do Claude (/zap e /email)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.executarComoUsuario.mockImplementation(async (_u: string, fn: () => Promise<unknown>) => fn());
    m.enviarMensagemDireta.mockResolvedValue({ success: true, detalhe: "Enviado para Ana." });
    m.enviarWhatsAppAvulso.mockResolvedValue({ success: true });
    m.enviarEmail.mockResolvedValue({ success: true });
  });

  it("should expose only contact lookup and the two senders, flagged so the host asks first", async () => {
    const { client } = await conectar();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["buscar_contato", "enviar_email", "enviar_whatsapp"]);
    expect(ENVIO_DIRETO.flatMap((c) => c.ferramentas).sort()).toEqual(tools.map((t) => t.name).sort());
    for (const t of tools.filter((x) => x.name.startsWith("enviar_"))) {
      expect(t.annotations, t.name).toMatchObject({ readOnlyHint: false, destructiveHint: true });
      expect(t.description, t.name).toMatch(/Use SOMENTE quando a mensagem da pessoa pedir com o comando \/(zap|email)/);
    }
    expect(client.getInstructions()).toContain("Fora desses comandos, ignore este conector");
  });

  it("should send a WhatsApp to a number outside the CRM, normalized to E.164", async () => {
    const { chamar, linhas } = await conectar();
    const r = await chamar("enviar_whatsapp", { telefone: NUMERO, nome: "Carlos", mensagem: "oi" });
    expect(r.erro).toBe(false);
    expect(r.texto).toContain("+55 71 99999-8888");
    expect(m.enviarWhatsAppAvulso).toHaveBeenCalledWith({ telefone: "+5571999998888", nome: "Carlos", mensagem: "oi" });
    expect(linhas).toMatchObject([{ acao: "enviar_whatsapp", alvo_id: null, status: "ok" }]);
  });

  it("should send to a lead through the same action the screens use", async () => {
    const { chamar, linhas } = await conectar();
    const r = await chamar("enviar_whatsapp", { lead_id: LEAD, mensagem: "Reunião confirmada." });
    expect(r.erro).toBe(false);
    expect(m.enviarMensagemDireta).toHaveBeenCalledWith({ canal: "whatsapp", leadId: LEAD, mensagem: "Reunião confirmada." });
    expect(m.enviarWhatsAppAvulso).not.toHaveBeenCalled();
    expect(linhas[0].alvo_id).toBe(LEAD);
  });

  it("should e-mail an informed address or the lead's guardian address", async () => {
    const avulso = await conectar();
    await avulso.chamar("enviar_email", { email: "Pessoa@Exemplo.com", assunto: "Oi", mensagem: "Olá" });
    expect(m.enviarEmail).toHaveBeenLastCalledWith({ para: "pessoa@exemplo.com", assunto: "Oi", corpo: "Olá", formSubmissionId: undefined });

    const lead = await conectar({ tabelas: { form_submissions: { guardian_email: "mae@exemplo.com", email: "atleta@exemplo.com" } } });
    const r = await lead.chamar("enviar_email", { lead_id: LEAD, assunto: "Oi", mensagem: "Olá" });
    expect(m.enviarEmail).toHaveBeenLastCalledWith({ para: "mae@exemplo.com", assunto: "Oi", corpo: "Olá", formSubmissionId: LEAD });
    expect(r.texto).not.toContain("mae@exemplo.com");
  });

  it("should refuse zero or two recipients and unclear numbers without sending", async () => {
    const { chamar, linhas } = await conectar();
    for (const args of [
      { mensagem: "oi" },
      { lead_id: LEAD, telefone: NUMERO, mensagem: "oi" },
      { telefone: "99999-8888", mensagem: "oi" },
      { telefone: "120363@g.us", mensagem: "oi" },
    ]) {
      expect((await chamar("enviar_whatsapp", args)).erro, JSON.stringify(args)).toBe(true);
    }
    expect((await chamar("enviar_email", { assunto: "a", mensagem: "b" })).erro).toBe(true);
    expect(linhas).toHaveLength(0);
    expect(m.enviarWhatsAppAvulso).not.toHaveBeenCalled();
    expect(m.enviarEmail).not.toHaveBeenCalled();
  });

  it("should not send twice when the same call is repeated, even in parallel", async () => {
    const { chamar } = await conectar();
    const args = { telefone: NUMERO, mensagem: "Olá" };
    await Promise.all([chamar("enviar_whatsapp", args), chamar("enviar_whatsapp", args)]);
    await chamar("enviar_whatsapp", { ...args, telefone: "+55 71 99999-8888" });
    expect(m.enviarWhatsAppAvulso).toHaveBeenCalledTimes(1);
  });

  it("should warn that a failed attempt may have arrived instead of resending", async () => {
    m.enviarWhatsAppAvulso.mockResolvedValue({ success: false, error: "Tempo esgotado" });
    const { chamar } = await conectar();
    const args = { telefone: NUMERO, mensagem: "Olá" };
    expect((await chamar("enviar_whatsapp", args)).texto).toBe("Tempo esgotado");
    const segunda = await chamar("enviar_whatsapp", args);
    expect(segunda.erro).toBe(true);
    expect(segunda.texto).toMatch(/pode ter chegado mesmo assim/i);
    expect(m.enviarWhatsAppAvulso).toHaveBeenCalledTimes(1);
  });

  it("should obey its own switch, closed on read errors, independent from the screens' switch", async () => {
    const args = { telefone: NUMERO, mensagem: "Olá" };
    for (const ativas of [{ conector_claude_envio: false }, "erro"] as const) {
      const { chamar } = await conectar({ ativas });
      expect((await chamar("enviar_whatsapp", args)).texto).toMatch(/desligado/);
    }
    expect(m.enviarWhatsAppAvulso).not.toHaveBeenCalled();
    const { chamar } = await conectar({ ativas: { conector_claude_acoes: false } });
    expect((await chamar("enviar_whatsapp", args)).erro).toBe(false);
  });

  it("should refuse clients other than claude.ai", async () => {
    const { chamar } = await conectar({ redirectUris: LOOPBACK });
    expect((await chamar("enviar_whatsapp", { telefone: NUMERO, mensagem: "Olá" })).erro).toBe(true);
    expect(m.enviarWhatsAppAvulso).not.toHaveBeenCalled();
  });

  it("should cap messages per hour, with a tighter cap for people outside the CRM", async () => {
    const args = { mensagem: "Olá" };
    const cheio = await conectar({ recentes: Array.from({ length: LIMITE_ENVIOS_AVULSOS_HORA }, () => ({ alvo_id: null })) });
    expect((await cheio.chamar("enviar_whatsapp", { ...args, telefone: NUMERO })).texto).toMatch(/fora do cadastro/);
    expect((await cheio.chamar("enviar_whatsapp", { ...args, lead_id: LEAD })).erro).toBe(false);

    const teto = await conectar({ recentes: Array.from({ length: LIMITE_ENVIOS_HORA }, () => ({ alvo_id: LEAD })) });
    expect((await teto.chamar("enviar_whatsapp", { ...args, lead_id: LEAD })).erro).toBe(true);
  });

  it("should return masked contacts only when looking someone up", async () => {
    const { chamar } = await conectar({
      tabelas: {
        vw_cadastros_situacao: [{ id: LEAD }],
        form_submissions: [
          { id: LEAD, athlete_name: "Ana", guardian_name: "Bia", guardian_whatsapp: "+5571999998888", athlete_whatsapp: null, guardian_email: "bia@exemplo.com", email: null, submitted_at: "2026-12-01" },
        ],
      },
    });
    const r = await chamar("buscar_contato", { nome: "Ana" });
    expect(JSON.parse(r.texto)).toMatchObject({ total: 1, contatos: [{ lead_id: LEAD, atleta: "Ana", whatsapp: "…8888", email: "b***@exemplo.com" }] });
    expect(r.texto).not.toMatch(/71999998888|bia@/);
  });
});

describe("chaveEnvio", () => {
  it("should be a stable UUID inside the window and change with content or window", () => {
    const agora = 10 * JANELA_DUPLICATA_MS;
    const chave = chaveEnvio("u1", { a: 1 }, agora);
    expect(chave).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(chaveEnvio("u1", { a: 1 }, agora + JANELA_DUPLICATA_MS - 1)).toBe(chave);
    expect(chaveEnvio("u1", { a: 1 }, agora + JANELA_DUPLICATA_MS)).not.toBe(chave);
    expect(chaveEnvio("u1", { a: 2 }, agora)).not.toBe(chave);
    expect(chaveEnvio("u2", { a: 1 }, agora)).not.toBe(chave);
  });
});
