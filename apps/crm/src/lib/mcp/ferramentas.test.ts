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

import { criarTarefa } from "@/lib/actions/automacoes";
import { runChecksGeral } from "@/lib/observabilidade-checks";
import { moverDeal } from "@/lib/actions/deals";
import { aprovarLead, reprovarLead } from "@/lib/actions/leads";

import { ACOES_SO_TELA } from "./acoes";
import { type ContextoMcp } from "./auth";
import { ACOES_COM_CLIQUE, ferramentasDescritas, PREPAROS } from "./capacidades";
import { criarServidorMcp } from "./ferramentas";

type Resposta = { data: unknown; error: { message: string; code?: string } | null; count?: number | null };
/** Função = a resposta depende dos filtros desta consulta (`[metodo, ...args]`). */
type RespostaDaTabela = Resposta | ((filtros: unknown[][]) => Resposta);

const ORIGEM = "https://engine.teste";
const LEITURAS = [
  "agenda_reunioes",
  "buscar_leads",
  "caixa_email",
  "caixa_whatsapp",
  "cobranca_parcelas",
  "compor_mensagem",
  "conversa_email",
  "conversa_whatsapp",
  "dossie_lead",
  "fila_aprovacao",
  "fluxos_resumo",
  "funil_periodo",
  "listar_deals",
  "marketing_cac",
  "painel_executivo",
  "preparar_decisao_lead",
  "preparar_mudanca_etapa",
  "preparar_tarefa",
  "resumo_pipeline",
  "saude_sistema",
  "tarefas_abertas",
];

/** Query builder falso: qualquer encadeamento devolve o mesmo builder; `await` resolve a resposta da tabela. */
function supabaseFalso(respostas: Record<string, RespostaDaTabela>) {
  // Cada filtro aplicado fica registrado: dá para provar que a consulta
  // filtrou de verdade (ex.: o chatbot de boas-vindas), não só que ela rodou.
  const filtros: unknown[][] = [];
  const from = vi.fn((tabela: string) => {
    const resposta = respostas[tabela] ?? { data: [], error: null, count: 0 };
    const builder: Record<string, unknown> = {};
    const daConsulta: unknown[][] = [];
    for (const metodo of ["select", "eq", "neq", "in", "is", "like", "ilike", "gte", "lte", "lt", "not", "or", "order", "limit", "range", "maybeSingle"]) {
      builder[metodo] = (...args: unknown[]) => {
        filtros.push([tabela, metodo, ...args]);
        daConsulta.push([metodo, ...args]);
        return builder;
      };
    }
    builder.then = (ok: (r: Resposta) => unknown, erro: (e: unknown) => unknown) => Promise.resolve(typeof resposta === "function" ? resposta(daConsulta) : resposta).then(ok, erro);
    return builder;
  });
  return { from, filtros };
}

async function conectar(respostas: Record<string, RespostaDaTabela>) {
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

  it("should describe every registered tool on the consent screen and nothing else", async () => {
    const { client } = await conectar({});
    const { tools } = await client.listTools();
    expect(ferramentasDescritas()).toEqual(tools.map((t) => t.name).sort());
    // Toda ação só-da-tela com efeito aparece em "Só com o seu clique", e nenhum preparo é ação.
    const acoesNaTela = new Set(ACOES_COM_CLIQUE.flatMap((c) => c.ferramentas));
    for (const nome of ACOES_SO_TELA.filter((n) => n !== "abrir_sessao_tela")) expect(acoesNaTela, nome).toContain(nome);
    for (const p of PREPAROS) for (const nome of p.ferramentas) expect(ACOES_SO_TELA as readonly string[]).not.toContain(nome);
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
          { message_id: "m2", phone: "5571999998888", momment: "2026-12-10T12:05:00Z", from_me: true, texto: "Resposta", tipo: "text" },
          { message_id: "m1", phone: "557199998888", momment: "2026-12-10T12:00:00Z", from_me: false, texto: "Pergunta", tipo: "text" },
        ],
        error: null,
      },
      whatsapp_status_entrega: { data: null, error: { message: "relation does not exist", code: "PGRST205" } },
    });
    const r = await client.callTool({ name: "conversa_whatsapp", arguments: { lead_id: "7f3a1c2e-4b5d-4e6f-8a9b-0c1d2e3f4a5b" } });
    const dados = JSON.parse(textoDe(r)) as { mensagens: { de: string; texto: string }[] };
    expect(dados.mensagens.map((m) => [m.de, m.texto])).toEqual([
      ["familia", "Pergunta"],
      ["equipe", "Resposta"],
    ]);
    expect(supabase.from).toHaveBeenCalledWith("whatsapp_mensagens");
    // Sem a tabela de avisos (Engine no ar antes da migration) a conversa abre e não inventa entrega.
    expect(dados).toMatchObject({ avisos_entrega: "inativos", ultimo_envio: { recebeu: "sem_aviso", leu: "sem_aviso", respondeu: false } });
  });

  it("should open a conversation by phone, name the lead behind it and refuse an unclear target", async () => {
    const lead = { id: "7f3a1c2e-4b5d-4e6f-8a9b-0c1d2e3f4a5b", athlete_name: "Pedro", guardian_name: "Mariana", guardian_whatsapp: "71999998888", athlete_whatsapp: null };
    const { client, supabase } = await conectar({
      vw_cadastros_situacao: { data: [{ ...lead, id: "outro", guardian_whatsapp: "11999998888" }, lead], error: null },
      whatsapp_mensagens: { data: [{ message_id: "m1", phone: "557199998888", momment: "2026-12-10T12:00:00Z", from_me: false, texto: "Oi", tipo: "text" }], error: null },
    });
    const chamar = (args: Record<string, unknown>) => client.callTool({ name: "conversa_whatsapp", arguments: args });
    const r = await chamar({ telefone: "(71) 99999-8888" });
    expect(JSON.parse(textoDe(r))).toMatchObject({ lead_id: lead.id, atleta: "Pedro", telefone: "…8888", ultimo_envio: null, esperando_resposta_da_equipe: true });
    expect(textoDe(r)).not.toContain("99998888");
    const buscados = supabase.filtros.find((f) => f[0] === "whatsapp_mensagens" && f[1] === "in")?.[3];
    expect(buscados).toEqual(expect.arrayContaining(["5571999998888", "557199998888"]));
    for (const args of [{}, { telefone: "99999-8888" }, { telefone: "71999998888", lead_id: lead.id }]) {
      expect((await chamar(args)).isError, JSON.stringify(args)).toBe(true);
    }
  });

  it("should say whose number is open and where a reply would really go", async () => {
    const lead = { id: "7f3a1c2e-4b5d-4e6f-8a9b-0c1d2e3f4a5b", athlete_name: "Pedro", guardian_name: "Mariana", guardian_whatsapp: "71999998888", athlete_whatsapp: "71988887777" };
    const { client } = await conectar({ vw_cadastros_situacao: { data: [lead], error: null } });
    const abrir = async (telefone: string) => JSON.parse(textoDe(await client.callTool({ name: "conversa_whatsapp", arguments: { telefone } }))) as unknown;
    // O envio pelo cadastro vai para a responsável: na conversa do atleta o "Responder" não pode mostrar o número dele.
    expect(await abrir("71 98888-7777")).toMatchObject({ telefone: "…7777", numero_de: "atleta", responder_neste_numero: false, destino_resposta: "…8888" });
    expect(await abrir("71 99999-8888")).toMatchObject({ telefone: "…8888", numero_de: "responsavel", responder_neste_numero: true, destino_resposta: "…8888" });
    // Mesmo final, outro país: não é da família.
    expect(await abrir("+1 719 988 7777")).toMatchObject({ lead_id: null, responder_neste_numero: false, destino_resposta: null });
  });

  it("should stop claiming a missing receipt when the delivery notices went silent", async () => {
    const dias = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
    const abrir = async (ultimoAviso: string) => {
      const { client } = await conectar({
        whatsapp_mensagens: { data: [{ message_id: "m1", phone: "5571999998888", momment: dias(1), from_me: true, texto: "Oi", tipo: "text" }], error: null },
        whatsapp_status_entrega: (filtros) => {
          const ordem = filtros.find(([metodo]) => metodo === "order")?.[2] as { ascending: boolean } | undefined;
          return { data: ordem ? [{ created_at: ordem.ascending ? dias(30) : ultimoAviso }] : [], error: null };
        },
      });
      return JSON.parse(textoDe(await client.callTool({ name: "conversa_whatsapp", arguments: { telefone: "71 99999-8888" } }))) as unknown;
    };
    expect(await abrir(dias(0))).toMatchObject({ avisos_entrega: "ativos", ultimo_envio: { recebeu: "ainda_nao" } });
    expect(await abrir(dias(5))).toMatchObject({ avisos_entrega: "parados", ultimo_envio: { recebeu: "sem_aviso", leu: "sem_aviso" } });
  });

  describe("caixas e fluxos (só visualização)", () => {
    const LEAD = "7f3a1c2e-4b5d-4e6f-8a9b-0c1d2e3f4a5b";
    const CONVERSA = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
    const FLUXO = "2c3d4e5f-6071-4b8c-9d0e-1f2a3b4c5d6e";
    const dadosDe = (r: unknown) => JSON.parse(textoDe(r)) as Record<string, unknown>;
    const horasAtras = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

    it("should list the families waiting for an answer with the lead id and a masked number", async () => {
      const { client } = await conectar({
        whatsapp_mensagens: {
          data: [
            { id: CONVERSA, message_id: "m1", texto: "Podemos  falar\namanhã?", tipo: "text", from_me: false, phone: "5571999998888", momment: horasAtras(2), created_at: horasAtras(2) },
            { id: "x", from_me: true, phone: "5571999998888", momment: horasAtras(30), created_at: horasAtras(30) },
          ],
          error: null,
        },
        form_submissions: {
          data: [
            {
              id: LEAD,
              athlete_name: "Pedro",
              guardian_name: "Mariana",
              athlete_whatsapp: null,
              guardian_whatsapp: "71999998888",
              qualification_classification: "QUENTE",
              meeting_scheduled: false,
            },
          ],
          error: null,
        },
      });
      const r = await client.callTool({ name: "caixa_whatsapp", arguments: {} });
      expect(r.isError).toBeFalsy();
      const dados = dadosDe(r) as { totais: Record<string, number>; conversas: Record<string, unknown>[] };
      expect(dados.totais).toMatchObject({ todas: 1, aguardando_voce: 1 });
      expect(dados.conversas).toHaveLength(1);
      expect(dados.conversas[0]).toMatchObject({
        conversa_id: CONVERSA,
        lead_id: LEAD,
        classe_ia: "QUENTE",
        telefone: "…8888",
        estado: "aguardando_voce",
        ultima_de: "familia",
        previa: "Podemos falar amanhã?",
        situacao: null,
      });
      expect(textoDe(r)).not.toContain("5571999998888");
    });

    it("should count every conversation in the totals even when the list is cut", async () => {
      const mensagens = Array.from({ length: 150 }, (_, i) => ({
        id: `c${i}`,
        message_id: `m${i}`,
        from_me: true,
        phone: `55719${String(i).padStart(8, "0")}`,
        momment: horasAtras(i + 1),
        created_at: horasAtras(i + 1),
      }));
      const { client } = await conectar({
        whatsapp_mensagens: { data: mensagens, error: null },
        form_submissions: { data: [], error: null },
        whatsapp_status_entrega: { data: [{ message_id: "m0", entregue_em: horasAtras(1), lida_em: null, created_at: horasAtras(2.5) }], error: null },
      });
      const r = await client.callTool({ name: "caixa_whatsapp", arguments: {} });
      const dados = dadosDe(r) as { totais: Record<string, number>; recentes: number; conversas: { conversa_id: string; situacao: string }[] };
      expect(dados.totais.aguardando_familia).toBe(150);
      // 25 mais recentes + as 15 que esperam há mais tempo, sem repetir.
      expect(dados.recentes).toBe(25);
      expect(dados.conversas).toHaveLength(40);
      expect(new Set(dados.conversas.map((c) => c.conversa_id)).size).toBe(40);
      expect(dados.conversas.at(-1)?.conversa_id).toBe("c149");
      // Com aviso, sem aviso ainda, e de antes de os avisos existirem.
      expect(dados.conversas.slice(0, 3).map((c) => c.situacao)).toEqual(["entregue", "aguardando_entrega", "enviada"]);
    });

    it("should find a conversation by name or by any spelling of the number", async () => {
      const { client } = await conectar({
        whatsapp_mensagens: (filtros) => ({
          data: [
            { id: "a", message_id: "ma", from_me: false, phone: "557199998888", momment: horasAtras(1), created_at: horasAtras(1) },
            { id: "b", message_id: "mb", from_me: false, phone: "5511988887777", momment: horasAtras(2), created_at: horasAtras(2) },
          ].filter((m) => {
            const nome = filtros.find(([metodo, coluna]) => metodo === "ilike" && coluna === "sender_name")?.[2];
            return nome === undefined || (nome === "%dani%" && m.id === "b");
          }),
          error: null,
        }),
        form_submissions: {
          data: [{ id: LEAD, athlete_name: "Pedro", guardian_name: "Mariana Araújo", athlete_whatsapp: null, guardian_whatsapp: "71999998888", qualification_classification: "MORNO", meeting_scheduled: false }],
          error: null,
        },
      });
      const achar = async (busca: string) => {
        const dados = dadosDe(await client.callTool({ name: "caixa_whatsapp", arguments: { busca } })) as { periodo: string; conversas: { conversa_id: string }[] };
        expect(dados.periodo).toBe("tudo");
        return dados.conversas.map((c) => c.conversa_id);
      };
      expect(await achar("araujo")).toEqual(["a"]);
      expect(await achar("pedro")).toEqual(["a"]);
      // Fora do cadastro, o nome só existe no WhatsApp.
      expect(await achar("dani")).toEqual(["b"]);
      expect(await achar("(71) 99999-8888")).toEqual(["a"]);
      expect(await achar("8888")).toEqual(["a", "b"]);
      expect(await achar("ninguém")).toEqual([]);
    });

    it("should report an error when the leads cannot be read instead of nameless conversations", async () => {
      const { client } = await conectar({
        whatsapp_mensagens: { data: [{ from_me: false, phone: "5571999998888", momment: horasAtras(2), created_at: horasAtras(2) }], error: null },
        form_submissions: { data: null, error: { message: "timeout" } },
      });
      const r = await client.callTool({ name: "caixa_whatsapp", arguments: {} });
      expect(r.isError).toBe(true);
      expect(textoDe(r)).toContain("cadastros dos leads");
    });

    it("should report an error instead of an empty WhatsApp inbox when the messages cannot be read", async () => {
      const { client } = await conectar({ whatsapp_mensagens: { data: null, error: { message: "timeout" } } });
      const r = await client.callTool({ name: "caixa_whatsapp", arguments: {} });
      expect(r.isError).toBe(true);
      expect(textoDe(r)).toContain("Erro ao ler as conversas");
    });

    it("should list received e-mails with the linked lead and the outside address masked", async () => {
      const { client } = await conectar({
        emails_mensagens: {
          data: [
            {
              id: "e1",
              direcao: "recebido",
              de_email: "familia@exemplo.com",
              para_email: "contato@bolsaatletausa.com",
              assunto: "Dúvida sobre a reunião",
              snippet: "Olá, podemos remarcar?",
              form_submission_id: LEAD,
              gmail_thread_id: "thr_1",
              mensagem_em: horasAtras(1),
              caixa_email: "contato@bolsaatletausa.com",
              entregue_at: null,
              aberto_at: null,
              bounce_at: null,
              falha_motivo: null,
            },
          ],
          error: null,
          count: 1,
        },
        form_submissions: { data: [{ id: LEAD, athlete_name: "Pedro", guardian_name: "Mariana" }], error: null },
      });
      const r = await client.callTool({ name: "caixa_email", arguments: {} });
      const dados = dadosDe(r) as { total: number; emails: Record<string, unknown>[] };
      expect(dados.total).toBe(1);
      expect(dados.emails[0]).toMatchObject({ thread_id: "thr_1", lead_id: LEAD, atleta: "Pedro", caixa: "contato@bolsaatletausa.com", situacao: null });
      expect(textoDe(r)).not.toContain("familia@exemplo.com");
    });

    it("should require exactly one of lead_id or thread_id to read an e-mail conversation", async () => {
      const { client } = await conectar({});
      for (const args of [{}, { lead_id: LEAD, thread_id: "thr_1" }]) {
        const r = await client.callTool({ name: "conversa_email", arguments: args });
        expect(r.isError, JSON.stringify(args)).toBe(true);
      }
    });

    it("should read an e-mail conversation oldest first with the reply destination masked", async () => {
      const email = (id: string, direcao: string, horas: number) => ({
        id,
        direcao,
        de_email: direcao === "recebido" ? "familia@exemplo.com" : "contato@bolsaatletausa.com",
        para_email: direcao === "recebido" ? "contato@bolsaatletausa.com" : "familia@exemplo.com",
        assunto: "Reunião",
        snippet: null,
        corpo_text: `texto ${id}\n\nEm qua., Mariana <familia@exemplo.com> escreveu para contato@bolsaatletausa.com`,
        form_submission_id: LEAD,
        gmail_thread_id: "thr_1",
        mensagem_em: horasAtras(horas),
        caixa_email: "contato@bolsaatletausa.com",
        entregue_at: null,
        aberto_at: direcao === "enviado" ? horasAtras(horas) : null,
        bounce_at: null,
        falha_motivo: null,
      });
      const { client } = await conectar({
        emails_mensagens: { data: [email("e2", "enviado", 1), email("e1", "recebido", 5)], error: null },
        form_submissions: { data: { athlete_name: "Pedro", guardian_name: "Mariana", guardian_email: "familia@exemplo.com", email: null }, error: null },
      });
      const r = await client.callTool({ name: "conversa_email", arguments: { thread_id: "thr_1" } });
      const dados = dadosDe(r) as { lead_id: string; email_destino: string; emails: { texto: string; situacao: string | null }[] };
      expect(dados.emails.map((e) => e.texto.split("\n")[0])).toEqual(["texto e1", "texto e2"]);
      expect(dados.emails[0].texto).toContain("<f***@exemplo.com> escreveu para contato@bolsaatletausa.com");
      expect(dados.emails[1].situacao).toBe("aberto");
      expect(dados.lead_id).toBe(LEAD);
      expect(dados.email_destino).toBe("f***@exemplo.com");
      expect(textoDe(r)).not.toContain("familia@exemplo.com");
    });

    it("should show the flows and the send scope without exposing the test list numbers", async () => {
      const { client } = await conectar({
        fluxos: {
          data: [
            {
              id: FLUXO,
              nome: "Boas-vindas do Instagram",
              descricao: null,
              canal: "whatsapp",
              gatilho: "mensagem_palavra_chave",
              gatilho_config: {},
              bloco_inicial_id: null,
              ativo: true,
              limite_hora: 30,
              reentrada_horas: 24,
              created_at: horasAtras(100),
            },
          ],
          error: null,
        },
        configuracoes_sistema: { data: { valor: { modo: "lista", telefones: ["5571999998888"], grupos: [] } }, error: null },
      });
      const r = await client.callTool({ name: "fluxos_resumo", arguments: {} });
      expect(r.isError).toBeFalsy();
      const dados = dadosDe(r) as { escopo: Record<string, unknown>; fluxos: Record<string, unknown>[] };
      expect(dados.escopo).toMatchObject({ modo: "lista", contatos_na_lista: 1, grupos_na_lista: 0 });
      expect(dados.fluxos[0]).toMatchObject({ id: FLUXO, ligado: true, canal: "WhatsApp" });
      expect(textoDe(r)).not.toContain("5571999998888");
    });

    it("should refuse the funnel of a flow that the flows list does not show (e.g. the welcome chatbot)", async () => {
      const { client, supabase } = await conectar({ fluxos: { data: null, error: null } });
      const r = await client.callTool({ name: "fluxos_resumo", arguments: { fluxo_id: FLUXO } });
      expect(r.isError).toBe(true);
      expect(textoDe(r)).toContain("Fluxo não encontrado");
      expect(supabase.filtros).toContainEqual(["fluxos", "neq", "gatilho", "boas_vindas"]);
      expect(supabase.from).not.toHaveBeenCalledWith("fluxo_eventos");
    });

    it("should report an error instead of zero captures when the flow events cannot be read", async () => {
      const { client, supabase } = await conectar({
        fluxos: {
          data: [
            {
              id: FLUXO,
              nome: "Palavra-chave",
              descricao: null,
              canal: "whatsapp",
              gatilho: "mensagem_palavra_chave",
              gatilho_config: {},
              bloco_inicial_id: null,
              ativo: true,
              limite_hora: 30,
              reentrada_horas: 24,
              created_at: horasAtras(100),
            },
          ],
          error: null,
        },
        fluxo_eventos: { data: null, error: { message: "timeout" } },
      });
      const r = await client.callTool({ name: "fluxos_resumo", arguments: {} });
      expect(r.isError).toBe(true);
      expect(textoDe(r)).toContain("fluxo_eventos");
      expect(supabase.filtros).toContainEqual(["fluxos", "neq", "gatilho", "boas_vindas"]);
    });

    it("should read the send scope the way the engine does (JSON string) and expose only counts", async () => {
      const { client } = await conectar({
        fluxos: { data: [], error: null },
        configuracoes_sistema: { data: { valor: JSON.stringify({ modo: "global", telefones: ["5571999998888"] }) }, error: null },
      });
      const r = await client.callTool({ name: "fluxos_resumo", arguments: {} });
      const dados = dadosDe(r) as { escopo: Record<string, unknown> };
      expect(dados.escopo).toMatchObject({ modo: "global", contatos_na_lista: 1, grupos_na_lista: 0 });
      expect(textoDe(r)).not.toContain("5571999998888");
    });

    it("should keep the automation and chatbot checks out of the system health", async () => {
      const check = (id: string, titulo: string, detalhes: string[] = []) => ({ id, titulo, status: "critico" as const, resumo: titulo, detalhes });
      vi.mocked(runChecksGeral).mockResolvedValue({
        verificadoEm: horasAtras(0),
        conexoes: [check("supabase", "Supabase"), check("scheduler_jobs", "Jobs do Cloud Scheduler", ["automation-engine-job falhando", "billing-reminders-job falhando"])],
        fluxos: [check("runs_presos", "Engine de automações (runs presos)"), check("chatbot_erro", "Chatbot autônomo (erros)"), check("entrada_zero", "Entrada de leads")],
        funil24h: { leads: 1, qualificados: 1, whatsappMarcado: 0, espelhadas: 0, reunioes: 0 },
      });
      const { client } = await conectar({});
      const r = await client.callTool({ name: "saude_sistema", arguments: {} });
      expect(r.isError).toBeFalsy();
      const texto = textoDe(r);
      expect(texto).not.toMatch(/automa|chatbot/i);
      expect(texto).toContain("billing-reminders-job falhando");
      expect((dadosDe(r) as { criticos: number }).criticos).toBe(3);
    });
  });
  describe("preparar ação pelo chat (quadro de confirmação)", () => {
    const LEAD = "7f3a1c2e-4b5d-4e6f-8a9b-0c1d2e3f4a5b";
    const DEAL = "1b2c3d4e-5f60-4a7b-8c9d-0e1f2a3b4c5d";
    const dadosDe = (r: unknown) => JSON.parse(textoDe(r)) as Record<string, unknown>;
    const leadPendente = {
      id: LEAD,
      athlete_name: "Pedro",
      guardian_name: "Mariana",
      guardian_profession: "Médica",
      investment_range: "30k-40k",
      qualification_classification: "QUENTE",
      qualification_reason: "Tier A",
      score_financeiro: 82,
      aprovacao_status: "pendente",
    };

    it("should prepare an approval card without approving the lead", async () => {
      const { client } = await conectar({ form_submissions: { data: leadPendente, error: null } });
      const r = await client.callTool({ name: "preparar_decisao_lead", arguments: { lead_id: LEAD, decisao: "aprovar" } });
      expect(r.isError).toBeFalsy();
      expect(dadosDe(r)).toMatchObject({ lead_id: LEAD, decisao: "aprovar", atleta: "Pedro", confirmado: false });
      expect(String(dadosDe(r).preparado_em)).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect(r._meta).toMatchObject({ "bausa/ferramenta": "preparar_decisao_lead" });
      expect(aprovarLead).not.toHaveBeenCalled();
      expect(reprovarLead).not.toHaveBeenCalled();
    });

    it("should refuse to prepare a decision for a lead that is no longer pending", async () => {
      const { client } = await conectar({ form_submissions: { data: { ...leadPendente, aprovacao_status: "aprovado" }, error: null } });
      const r = await client.callTool({ name: "preparar_decisao_lead", arguments: { lead_id: LEAD, decisao: "reprovar" } });
      expect(r.isError).toBe(true);
      expect(textoDe(r)).toContain("não está na fila de aprovação");
    });

    it("should prepare a stage move by lead id with stage names and flag a step back", async () => {
      const { client } = await conectar({
        vw_cadastros_situacao: { data: { id: LEAD, athlete_name: "Pedro", deal_id: DEAL, deal_etapa: "proposta_enviada" }, error: null },
      });
      const r = await client.callTool({ name: "preparar_mudanca_etapa", arguments: { lead_id: LEAD, nova_etapa: "reuniao_marcada" } });
      expect(r.isError).toBeFalsy();
      const d = dadosDe(r);
      expect(d).toMatchObject({ deal_id: DEAL, lead_id: LEAD, etapa_atual: "proposta_enviada", nova_etapa: "reuniao_marcada", retrocesso: true, confirmado: false });
      expect(typeof d.nome_nova_etapa).toBe("string");
      expect(moverDeal).not.toHaveBeenCalled();
    });

    it("should refuse an unknown stage and list the valid ones for the model", async () => {
      const { client } = await conectar({});
      const r = await client.callTool({ name: "preparar_mudanca_etapa", arguments: { deal_id: DEAL, nova_etapa: "inventada" } });
      expect(r.isError).toBe(true);
      expect(textoDe(r)).toContain("Etapa desconhecida: inventada");
      expect(textoDe(r)).toContain("proposta_enviada");
    });

    it("should not prepare a stage move for a lead that has no deal yet", async () => {
      const { client } = await conectar({
        vw_cadastros_situacao: { data: { id: LEAD, athlete_name: "Pedro", deal_id: null, deal_etapa: null }, error: null },
      });
      const r = await client.callTool({ name: "preparar_mudanca_etapa", arguments: { lead_id: LEAD, nova_etapa: "proposta_enviada" } });
      expect(r.isError).toBe(true);
      expect(textoDe(r)).toContain("ainda não tem deal");
    });

    it("should prepare a task linked to the lead's deal without creating it", async () => {
      const { client } = await conectar({
        vw_cadastros_situacao: { data: { id: LEAD, athlete_name: "Pedro", deal_id: DEAL, deal_etapa: "proposta_enviada" }, error: null },
      });
      const r = await client.callTool({
        name: "preparar_tarefa",
        arguments: { titulo: "Ligar para a Mariana", prazo: "2026-12-20T09:00:00-03:00", lead_id: LEAD },
      });
      expect(r.isError).toBeFalsy();
      expect(dadosDe(r)).toMatchObject({ titulo: "Ligar para a Mariana", prioridade: "media", deal_id: DEAL, atleta: "Pedro", sem_deal: false, confirmado: false });
      expect(criarTarefa).not.toHaveBeenCalled();
    });

    it("should prepare a task for a lead without deal, flagged as unlinked", async () => {
      const { client } = await conectar({
        vw_cadastros_situacao: { data: { id: LEAD, athlete_name: "Pedro", deal_id: null, deal_etapa: null }, error: null },
      });
      const r = await client.callTool({
        name: "preparar_tarefa",
        arguments: { titulo: "Conferir cadastro", prazo: "2026-12-20T09:00:00-03:00", lead_id: LEAD },
      });
      expect(dadosDe(r)).toMatchObject({ deal_id: null, lead_id: LEAD, sem_deal: true });
    });

    const dealDoPedro = { id: DEAL, etapa: "reuniao_marcada", atleta: { nome_completo: "Pedro Almeida", form_submission_id: LEAD } };

    it("should prepare a stage move by deal id, naming the deal's own athlete", async () => {
      const { client } = await conectar({ deals: { data: dealDoPedro, error: null } });
      const r = await client.callTool({ name: "preparar_mudanca_etapa", arguments: { deal_id: DEAL, nova_etapa: "proposta_enviada", motivo_perda: "financeiro", detalhe_perda: "caro" } });
      expect(r.isError).toBeFalsy();
      const d = dadosDe(r);
      expect(d).toMatchObject({ deal_id: DEAL, lead_id: LEAD, atleta: "Pedro Almeida", etapa_atual: "reuniao_marcada", retrocesso: false });
      // Perda só acompanha o destino "perdido": o quadro não carrega campo que não vai executar.
      expect(d).toMatchObject({ motivo_perda: null, detalhe_perda: null });
      expect(obj(d.retrocesso_por_etapa)).toMatchObject({ lead: true, proposta_enviada: false });
    });

    it("should refuse to prepare a move to the stage the deal is already in", async () => {
      const { client } = await conectar({ deals: { data: dealDoPedro, error: null } });
      const r = await client.callTool({ name: "preparar_mudanca_etapa", arguments: { deal_id: DEAL, nova_etapa: "reuniao_marcada" } });
      expect(r.isError).toBe(true);
      expect(textoDe(r)).toContain("já está em");
    });

    it("should ask for a deal or a lead when neither is given", async () => {
      const { client } = await conectar({});
      const r = await client.callTool({ name: "preparar_mudanca_etapa", arguments: { nova_etapa: "proposta_enviada" } });
      expect(r.isError).toBe(true);
      expect(textoDe(r)).toContain("Informe `deal_id` ou `lead_id`");
    });

    it("should give every card its own key and never a screen token", async () => {
      const { client } = await conectar({ form_submissions: { data: leadPendente, error: null } });
      const args = { name: "preparar_decisao_lead", arguments: { lead_id: LEAD, decisao: "aprovar" } };
      const [a, b] = [await client.callTool(args), await client.callTool(args)];
      const chave = String(dadosDe(a).chave_quadro);
      expect(chave).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
      expect(dadosDe(b).chave_quadro).not.toBe(chave);
      expect(JSON.stringify(a)).not.toMatch(/tokenTela|"token"/);
    });

    it("should not promise an automatic message the Engine may hold back", async () => {
      const { client } = await conectar({ form_submissions: { data: leadPendente, error: null } });
      const r = await client.callTool({ name: "preparar_decisao_lead", arguments: { lead_id: LEAD, decisao: "aprovar" } });
      expect(String(dadosDe(r).efeito)).toContain("regras de sempre");
    });
  });
});

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
