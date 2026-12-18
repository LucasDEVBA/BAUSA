import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";

const dossie = vi.hoisted(() => ({ obterLeadDossieInterno: vi.fn() }));
vi.mock("@/lib/leads-lista", () => dossie);
// Módulos pesados que as leituras de gestão e as ações importam: aqui só
// interessa o servidor MCP (lista, visibilidade, leituras de tabela).
vi.mock("@/lib/war-room-queries", () => ({
  fetchWarRoomMetrics: vi.fn(),
  fetchCriticalAlertCounts: vi.fn(),
  fetchUpcomingActions: vi.fn(),
  fetchLeadsAguardandoAprovacao: vi.fn(),
}));
vi.mock("@/lib/cac-queries", () => ({ fetchCacMetrics: vi.fn() }));
vi.mock("@/lib/observabilidade-checks", () => ({ runChecksGeral: vi.fn() }));
vi.mock("@/lib/actions/deals", () => ({ moverDeal: vi.fn() }));
vi.mock("@/lib/actions/leads", () => ({ aprovarLead: vi.fn(), reprovarLead: vi.fn() }));
vi.mock("@/lib/actions/mensagem-direta", () => ({ enviarMensagemDireta: vi.fn() }));
vi.mock("@/lib/actions/automacoes", () => ({ criarTarefa: vi.fn() }));

import { ACOES_SO_TELA } from "./acoes";
import { type ContextoMcp } from "./auth";
import { criarServidorMcp } from "./ferramentas";

type Resposta = { data: unknown; error: { message: string } | null; count?: number | null };

const ORIGEM = "https://engine.teste";
const LEITURAS = [
  "agenda_reunioes",
  "buscar_leads",
  "cobranca_parcelas",
  "compor_mensagem",
  "conversa_whatsapp",
  "dossie_lead",
  "fila_aprovacao",
  "funil_periodo",
  "listar_deals",
  "marketing_cac",
  "painel_executivo",
  "resumo_pipeline",
  "saude_sistema",
  "tarefas_abertas",
];

/** Query builder falso: qualquer encadeamento devolve o mesmo builder; `await` resolve a resposta da tabela. */
function supabaseFalso(respostas: Record<string, Resposta>) {
  const from = vi.fn((tabela: string) => {
    const resposta = respostas[tabela] ?? { data: [], error: null, count: 0 };
    const builder: Record<string, unknown> = {};
    for (const metodo of ["select", "eq", "in", "is", "gte", "lte", "lt", "not", "or", "order", "limit", "range", "maybeSingle"]) {
      builder[metodo] = () => builder;
    }
    builder.then = (ok: (r: Resposta) => unknown, erro: (e: unknown) => unknown) => Promise.resolve(resposta).then(ok, erro);
    return builder;
  });
  return { from };
}

async function conectar(respostas: Record<string, Resposta>) {
  const supabase = supabaseFalso(respostas);
  const ctx = { supabase, usuarioId: "u1", clientId: "c1" } as unknown as ContextoMcp;
  const [lado, ladoServidor] = InMemoryTransport.createLinkedPair();
  await criarServidorMcp(ctx, ORIGEM).connect(ladoServidor);
  const client = new Client({ name: "teste", version: "1.0.0" });
  await client.connect(lado);
  return { client, supabase };
}

const textoDe = (r: unknown): string => {
  const conteudo = (r as { content: { type: string; text: string }[] }).content;
  return conteudo[0]?.text ?? "";
};

type MetaUi = { ui?: { resourceUri?: string; visibility?: string[] } } | undefined;
const visibilidade = (t: { _meta?: unknown }) => (t._meta as MetaUi)?.ui?.visibility;

describe("conector MCP do Engine", () => {
  it("should list the read tools for the model and keep every action app-only", async () => {
    const { client } = await conectar({});
    const { tools } = await client.listTools();
    const doModelo = tools.filter((t) => !visibilidade(t)?.length || visibilidade(t)?.includes("model"));
    const soDaTela = tools.filter((t) => visibilidade(t)?.length && !visibilidade(t)?.includes("model"));

    expect(doModelo.map((t) => t.name).sort()).toEqual(LEITURAS);
    expect(soDaTela.map((t) => t.name).sort()).toEqual([...ACOES_SO_TELA].sort());
    for (const t of soDaTela) expect(visibilidade(t), t.name).toEqual(["app"]);
    for (const t of doModelo) {
      expect(t.annotations?.readOnlyHint, t.name).toBe(true);
      expect((t._meta as MetaUi)?.ui?.resourceUri, t.name).toMatch(/^ui:\/\/bausa-engine\/easy-[0-9a-f]{12}\.html$/);
    }
  });

  it("should serve the screen as an MCP App resource with a sandbox domain and no network access", async () => {
    const { client } = await conectar({});
    const { tools } = await client.listTools();
    const uri = (tools[0]._meta as MetaUi)?.ui?.resourceUri ?? "";
    const r = await client.readResource({ uri });
    const conteudo = r.contents[0] as { mimeType?: string; text?: string; _meta?: { ui?: Record<string, unknown> } };
    expect(conteudo.mimeType).toBe("text/html;profile=mcp-app");
    expect(conteudo.text).toContain("<!doctype html>");
    expect(conteudo._meta?.ui).toMatchObject({ csp: { connectDomains: [], resourceDomains: [] } });
    expect(String(conteudo._meta?.ui?.domain)).toMatch(/^[0-9a-f]{32}\.claudemcpcontent\.com$/);

    // Conversa antiga que guardou a URI de uma versão anterior da tela continua abrindo.
    const antiga = await client.readResource({ uri: "ui://bausa-engine/easy-000000000000.html" });
    expect((antiga.contents[0] as { text?: string }).text).toBe(conteudo.text);
  });

  it("should tag every result with the tool name and the Engine origin for the screen", async () => {
    const { client } = await conectar({});
    const r = await client.callTool({ name: "tarefas_abertas", arguments: {} });
    expect(r._meta).toMatchObject({ "bausa/ferramenta": "tarefas_abertas", "bausa/origem": ORIGEM });
  });

  it("should compute the pipeline conversion with signed contracts as wins and timing losses excluded", async () => {
    const { client } = await conectar({
      configuracoes_sistema: { data: [], error: null },
      deals: {
        data: [
          { etapa: "contrato_assinado", motivo_perda: null },
          { etapa: "sinal_pago", motivo_perda: null },
          { etapa: "perdido", motivo_perda: "financeiro" },
          { etapa: "perdido", motivo_perda: "timing" },
          { etapa: "lead", motivo_perda: null },
        ],
        error: null,
      },
    });
    const r = await client.callTool({ name: "resumo_pipeline", arguments: {} });
    const dados = JSON.parse(textoDe(r)) as Record<string, unknown>;
    expect(dados).toMatchObject({
      total_deals: 5,
      contratos_ganhos: 2,
      perdidos: 1,
      perdidos_por_timing_fora_da_taxa: 1,
      taxa_conversao_pct: 67,
      base_da_taxa: "2 ganhos de 3 decididos",
    });
  });

  it("should return an error result (never a partial number) when a query fails", async () => {
    const { client } = await conectar({
      form_submissions: { data: null, error: { message: "permission denied" }, count: null },
    });
    const r = await client.callTool({ name: "fila_aprovacao", arguments: {} });
    expect((r as { isError?: boolean }).isError).toBe(true);
    expect(textoDe(r)).toContain("permission denied");
  });

  it("should return the dossier with the approval decision and without full address or birth date", async () => {
    dossie.obterLeadDossieInterno.mockResolvedValue({
      id: "7f3a1c2e-4b5d-4e6f-8a9b-0c1d2e3f4a5b",
      athlete_name: "Atleta",
      age: 15,
      birth_date: "2011-03-02",
      address_street: "Rua X",
      address_number: "10",
      address_cep: "01310-100",
      address_city: "São Paulo",
      address_state: "SP",
    });
    const { client } = await conectar({
      form_submissions: {
        data: { aprovacao_status: "aprovado", aprovacao_decidida_em: "2026-11-10T12:00:00Z", aprovacao_motivo: null },
        error: null,
      },
    });
    const r = await client.callTool({ name: "dossie_lead", arguments: { id: "7f3a1c2e-4b5d-4e6f-8a9b-0c1d2e3f4a5b" } });
    const dados = JSON.parse(textoDe(r)) as Record<string, unknown>;
    expect(dados).toMatchObject({ age: 15, address_city: "São Paulo", aprovacao_status: "aprovado" });
    for (const campo of ["birth_date", "address_street", "address_number", "address_cep"]) {
      expect(dados, campo).not.toHaveProperty(campo);
    }
  });

  it("should reject a dossier request with an invalid id before touching the database", async () => {
    const { client, supabase } = await conectar({});
    const r = await client.callTool({ name: "dossie_lead", arguments: { id: "nao-e-uuid" } });
    expect((r as { isError?: boolean }).isError).toBe(true);
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it("should draft a message without sending it and with masked destinations", async () => {
    const { client } = await conectar({
      form_submissions: {
        data: {
          id: "7f3a1c2e-4b5d-4e6f-8a9b-0c1d2e3f4a5b",
          athlete_name: "Atleta",
          guardian_name: "Mãe",
          guardian_whatsapp: "5571999998888",
          athlete_whatsapp: null,
          guardian_email: "familia@exemplo.com",
          email: null,
        },
        error: null,
      },
    });
    const r = await client.callTool({
      name: "compor_mensagem",
      arguments: { lead_id: "7f3a1c2e-4b5d-4e6f-8a9b-0c1d2e3f4a5b", canal: "whatsapp", mensagem: "Olá, tudo bem?" },
    });
    const texto = textoDe(r);
    const dados = JSON.parse(texto) as Record<string, unknown>;
    expect(dados).toMatchObject({ enviado: false });
    expect(texto).not.toContain("5571999998888");
    expect(texto).not.toContain("familia@exemplo.com");
  });

  it("should read the WhatsApp thread by every spelling of the family's number, oldest first", async () => {
    const { client, supabase } = await conectar({
      form_submissions: {
        data: { id: "7f3a1c2e-4b5d-4e6f-8a9b-0c1d2e3f4a5b", athlete_name: "Atleta", guardian_name: "Mãe", guardian_whatsapp: "71999998888", athlete_whatsapp: null },
        error: null,
      },
      whatsapp_mensagens: {
        data: [
          { momment: "2026-12-10T12:05:00Z", from_me: true, texto: "Resposta", tipo: "text" },
          { momment: "2026-12-10T12:00:00Z", from_me: false, texto: "Pergunta", tipo: "text" },
        ],
        error: null,
      },
    });
    const r = await client.callTool({ name: "conversa_whatsapp", arguments: { lead_id: "7f3a1c2e-4b5d-4e6f-8a9b-0c1d2e3f4a5b" } });
    const dados = JSON.parse(textoDe(r)) as { mensagens: { de: string; texto: string }[] };
    expect(dados.mensagens.map((m) => [m.de, m.texto])).toEqual([
      ["familia", "Pergunta"],
      ["equipe", "Resposta"],
    ]);
    expect(supabase.from).toHaveBeenCalledWith("whatsapp_mensagens");
  });
});
