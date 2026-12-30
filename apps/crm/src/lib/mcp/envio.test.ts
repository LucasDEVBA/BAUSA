import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  enviarWhatsAppParaNumero: vi.fn(),
  enviarEmail: vi.fn(),
  executarComoUsuario: vi.fn(),
  admin: null as unknown,
}));
vi.mock("@/lib/actions/mensagem-direta", () => ({
  enviarMensagemDireta: vi.fn(),
  enviarWhatsAppParaNumero: m.enviarWhatsAppParaNumero,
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

import { CAMINHO_MCP_ENVIO, type ContextoMcp } from "./auth";
import { ENVIO_DIRETO } from "./capacidades";
import { sha256Hex } from "./comum";
import { conteudoPorLead } from "./contato-envio";
import { chaveEnvio, criarServidorEnvio } from "./envio";
import { JANELA_DUPLICATA_MS, LIMITE_ENVIOS_AVULSOS_HORA, LIMITE_ENVIOS_HORA } from "./limites";
import { SessaoDelegadaErro } from "./sessao-delegada";
import { dominioTelaClaude, URI_TELA } from "./tela";

const LEAD = "7f3a1c2e-4b5d-4e6f-8a9b-0c1d2e3f4a5b";
const CLAUDE_AI = ["https://claude.ai/api/mcp/auth_callback"];
const LOOPBACK = ["http://localhost:54321/callback"];
const NUMERO = "(71) 99999-8888";
const FICHA = {
  athlete_name: "Ana",
  guardian_name: "Bia",
  guardian_whatsapp: "+5571999998888",
  athlete_whatsapp: null,
  guardian_email: "mae@exemplo.com",
  email: "atleta@exemplo.com",
  address_country: "BR",
};
const COM_FICHA = { tabelas: { form_submissions: FICHA } };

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
            order: () => q,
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

describe("conector de envio do Claude (/easy-whatsapp e /easy-email)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.executarComoUsuario.mockImplementation(async (_u: string, fn: () => Promise<unknown>) => fn());
    m.enviarWhatsAppParaNumero.mockResolvedValue({ success: true });
    m.enviarEmail.mockResolvedValue({ success: true });
  });

  it("should expose only contact lookup, the two senders and the screen's follow-up, flagged so the host asks first", async () => {
    const { client } = await conectar();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["acompanhar_conversa", "buscar_contato", "enviar_email", "enviar_whatsapp"]);
    expect(ENVIO_DIRETO.flatMap((c) => c.ferramentas).sort()).toEqual(tools.map((t) => t.name).sort());
    for (const t of tools.filter((x) => x.name.startsWith("enviar_"))) {
      expect(t.annotations, t.name).toMatchObject({ readOnlyHint: false, destructiveHint: true });
      expect(t.description, t.name).toMatch(/Use SOMENTE quando a mensagem da pessoa pedir com o comando \/easy-(whatsapp|email) /);
    }
    expect(client.getInstructions()).toContain("Fora desses comandos, ignore este conector");
    expect(client.getInstructions()?.length, "o Claude corta as instruções em ~2 KB").toBeLessThan(2000);
    // O modelo dispara o envio; a conversa da família só a TELA busca.
    const ui = (nome: string) => tools.find((t) => t.name === nome)?._meta?.ui;
    expect(ui("enviar_whatsapp")).toMatchObject({ resourceUri: URI_TELA });
    expect(ui("acompanhar_conversa")).toMatchObject({ visibility: ["app"] });
    expect(ui("enviar_email")).toBeUndefined();
  });

  it("should serve the screen under the send connector's own address", async () => {
    const { client } = await conectar();
    const { contents } = await client.readResource({ uri: URI_TELA });
    expect(contents[0]._meta?.ui).toMatchObject({ domain: dominioTelaClaude("https://engine.teste", CAMINHO_MCP_ENVIO) });
    expect(dominioTelaClaude("https://engine.teste", CAMINHO_MCP_ENVIO)).not.toBe(dominioTelaClaude("https://engine.teste"));
  });

  it("should show the screen whether the person received, read and answered, without exposing the number", async () => {
    const { chamar } = await conectar({
      tabelas: {
        whatsapp_mensagens: [
          { message_id: "m2", phone: "5571999998888", from_me: false, texto: "Recebi, obrigada!", tipo: "text", momment: "2026-12-30T12:04:00Z", sender_name: "Bia" },
          { message_id: "m1", phone: "557199998888", from_me: true, texto: "Olá", tipo: "text", momment: "2026-12-30T12:00:00Z", sender_name: null },
        ],
        whatsapp_status_entrega: [{ message_id: "m1", entregue_em: "2026-12-30T12:00:05Z", lida_em: "2026-12-30T12:03:00Z", created_at: "2026-12-30T11:00:00Z" }],
      },
    });
    const r = await chamar("acompanhar_conversa", { telefone: NUMERO });
    expect(JSON.parse(r.texto)).toMatchObject({
      telefone: "…8888",
      nome_whatsapp: "Bia",
      ultimo_envio: { recebeu: "sim", leu: "sim", leu_em: "2026-12-30T12:03:00Z", respondeu: true, respondeu_em: "2026-12-30T12:04:00Z" },
      mensagens: [{ de: "equipe", texto: "Olá", situacao: "lida" }, { de: "familia", texto: "Recebi, obrigada!" }],
    });
    expect(r.texto).not.toContain("999998888");
    expect((await chamar("acompanhar_conversa", {})).erro).toBe(true);
  });

  it("should send a WhatsApp to a number outside the CRM, normalized to E.164", async () => {
    const { chamar, linhas } = await conectar();
    const r = await chamar("enviar_whatsapp", { telefone: NUMERO, nome: "Carlos", mensagem: "oi" });
    expect(r.erro).toBe(false);
    expect(r.texto).toContain("+55 71 99999-8888");
    expect(m.enviarWhatsAppParaNumero).toHaveBeenCalledWith({ telefone: "+5571999998888", nome: "Carlos", mensagem: "oi" });
    expect(linhas).toMatchObject([{ acao: "enviar_whatsapp", alvo_id: null, status: "ok" }]);
  });

  it("should send to a lead's guardian and say who actually received it", async () => {
    const { chamar, linhas } = await conectar(COM_FICHA);
    // "oi" tem 2 letras: o mínimo de 5 é do compositor das telas, não daqui.
    const r = await chamar("enviar_whatsapp", { lead_id: LEAD, mensagem: "oi" });
    expect(JSON.parse(r.texto).mensagem).toBe("WhatsApp enviado para Bia (…8888), responsável por Ana.");
    expect(m.enviarWhatsAppParaNumero).toHaveBeenCalledWith({ telefone: "+5571999998888", nome: "Bia", mensagem: "oi" });
    expect(linhas[0].alvo_id).toBe(LEAD);
  });

  it("should heal a lead's phone saved without 55 and refuse a broken one before recording anything", async () => {
    const semDdi = await conectar({ tabelas: { form_submissions: { ...FICHA, guardian_whatsapp: "+28999711222" } } });
    await semDdi.chamar("enviar_whatsapp", { lead_id: LEAD, mensagem: "Olá" });
    expect(m.enviarWhatsAppParaNumero).toHaveBeenLastCalledWith(expect.objectContaining({ telefone: "+5528999711222" }));

    const quebrado = await conectar({ tabelas: { form_submissions: { ...FICHA, guardian_whatsapp: "+31" } } });
    expect((await quebrado.chamar("enviar_whatsapp", { lead_id: LEAD, mensagem: "Olá" })).texto).toMatch(/telefone do cadastro/);
    expect(quebrado.linhas).toHaveLength(0);
  });

  it("should e-mail an informed address or the lead's guardian address", async () => {
    const avulso = await conectar();
    await avulso.chamar("enviar_email", { email: "pessoa@exemplo.com", assunto: "Oi", mensagem: "Olá" });
    expect(m.enviarEmail).toHaveBeenLastCalledWith({ para: "pessoa@exemplo.com", assunto: "Oi", corpo: "Olá", formSubmissionId: undefined });

    const lead = await conectar(COM_FICHA);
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
    expect(m.enviarWhatsAppParaNumero).not.toHaveBeenCalled();
    expect(m.enviarEmail).not.toHaveBeenCalled();
  });

  it("should not send twice when the same call is repeated, even in parallel", async () => {
    const { chamar } = await conectar();
    const args = { telefone: NUMERO, mensagem: "Olá" };
    await Promise.all([chamar("enviar_whatsapp", args), chamar("enviar_whatsapp", args)]);
    await chamar("enviar_whatsapp", { ...args, telefone: "+55 71 99999-8888" });
    expect(m.enviarWhatsAppParaNumero).toHaveBeenCalledTimes(1);
  });

  it("should not send twice to the same person reached by name and then by number", async () => {
    const { chamar } = await conectar(COM_FICHA);
    await chamar("enviar_whatsapp", { lead_id: LEAD, mensagem: "Olá" });
    const peloNumero = await chamar("enviar_whatsapp", { telefone: NUMERO, mensagem: "Olá" });
    expect(peloNumero.texto).toMatch(/já tinha sido feita/);
    await chamar("enviar_email", { lead_id: LEAD, assunto: "Oi", mensagem: "Olá" });
    await chamar("enviar_email", { email: "Mae@Exemplo.com", assunto: "Oi", mensagem: "Olá" });
    expect(m.enviarWhatsAppParaNumero).toHaveBeenCalledTimes(1);
    expect(m.enviarEmail).toHaveBeenCalledTimes(1);
  });

  it("should not repeat what a card of the main connector just sent, or may have sent", async () => {
    const hash = sha256Hex(JSON.stringify({ acao: "enviar_whatsapp", conteudo: conteudoPorLead(LEAD, "whatsapp", "Olá, tudo bem?") }));
    for (const [status, aviso] of [["ok", /acabou de ser enviada/], ["erro", /pode ter chegado/], ["executando", /ainda está sendo enviada/]] as const) {
      const { chamar } = await conectar({ ...COM_FICHA, recentes: [{ alvo_id: LEAD, payload_hash: hash, status }] });
      expect((await chamar("enviar_whatsapp", { lead_id: LEAD, mensagem: "Olá, tudo bem?" })).texto, status).toMatch(aviso);
    }
    expect(m.enviarWhatsAppParaNumero).not.toHaveBeenCalled();
  });

  it("should warn at the first unconfirmed failure and never tell the model to try again", async () => {
    m.enviarEmail.mockResolvedValue({ success: false, incerto: true, error: "Tempo esgotado (20s) ao enviar o e-mail. Tente novamente." });
    const { chamar } = await conectar();
    const args = { email: "a@exemplo.com", assunto: "Oi", mensagem: "Olá" };
    const primeira = await chamar("enviar_email", args);
    expect(primeira.erro).toBe(true);
    expect(primeira.texto).toMatch(/^Tempo esgotado \(20s\) ao enviar o e-mail\. Pode ter chegado mesmo assim/);
    expect(primeira.texto).not.toMatch(/tente novamente/i);
    expect((await chamar("enviar_email", args)).texto).toMatch(/pode ter chegado mesmo assim/i);
    expect(m.enviarEmail).toHaveBeenCalledTimes(1);
  });

  it("should allow a retry, without a false warning, when nothing was sent", async () => {
    m.executarComoUsuario.mockRejectedValueOnce(new SessaoDelegadaErro("Não foi possível abrir a sessão da ação."));
    const { chamar } = await conectar();
    const args = { telefone: NUMERO, mensagem: "Olá" };
    expect((await chamar("enviar_whatsapp", args)).texto).toBe("Não foi possível abrir a sessão da ação.");
    expect((await chamar("enviar_whatsapp", args)).erro).toBe(false);
    expect(m.enviarWhatsAppParaNumero).toHaveBeenCalledTimes(1);
  });

  it("should hold the hourly cap when the model fires many sends at once", async () => {
    const { chamar } = await conectar();
    const rs = await Promise.all(
      Array.from({ length: 40 }, (_, i) => chamar("enviar_whatsapp", { telefone: `71 99999-${String(1000 + i)}`, mensagem: "Olá" })),
    );
    expect(m.enviarWhatsAppParaNumero).toHaveBeenCalledTimes(LIMITE_ENVIOS_AVULSOS_HORA);
    expect(rs.filter((r) => !r.erro)).toHaveLength(LIMITE_ENVIOS_AVULSOS_HORA);
  });

  it("should obey its own switch, closed on read errors, independent from the screens' switch", async () => {
    const args = { telefone: NUMERO, mensagem: "Olá" };
    for (const ativas of [{ conector_claude_envio: false }, "erro"] as const) {
      const { chamar } = await conectar({ ativas });
      expect((await chamar("enviar_whatsapp", args)).texto).toMatch(/desligado/);
    }
    expect(m.enviarWhatsAppParaNumero).not.toHaveBeenCalled();
    const { chamar } = await conectar({ ativas: { conector_claude_acoes: false } });
    expect((await chamar("enviar_whatsapp", args)).erro).toBe(false);
  });

  it("should refuse clients other than claude.ai", async () => {
    const { chamar } = await conectar({ redirectUris: LOOPBACK });
    const r = await chamar("enviar_whatsapp", { telefone: NUMERO, mensagem: "Olá" });
    expect(r.erro).toBe(true);
    expect(r.texto).toMatch(/só funciona pelo Claude web ou app/);
    expect(m.enviarWhatsAppParaNumero).not.toHaveBeenCalled();
  });

  it("should cap messages per hour, with a tighter cap for people outside the CRM", async () => {
    const args = { mensagem: "Olá" };
    const cheio = await conectar({ ...COM_FICHA, recentes: Array.from({ length: LIMITE_ENVIOS_AVULSOS_HORA }, () => ({ alvo_id: null })) });
    expect((await cheio.chamar("enviar_whatsapp", { ...args, telefone: NUMERO })).texto).toMatch(/fora do cadastro/);
    expect((await cheio.chamar("enviar_whatsapp", { ...args, lead_id: LEAD })).erro).toBe(false);

    const teto = await conectar({ ...COM_FICHA, recentes: Array.from({ length: LIMITE_ENVIOS_HORA }, () => ({ alvo_id: LEAD })) });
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
