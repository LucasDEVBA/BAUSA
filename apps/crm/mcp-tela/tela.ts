// ════════════════════════════════════════════════════════════════════════
// Tela do Easy Control (BAUSA Engine) dentro do Claude — MCP Apps.
//
// Roda num iframe isolado do Claude. NÃO acessa a rede: tudo passa pela ponte
// do App (callServerTool → /api/mcp com o token OAuth da pessoa). Gerada para
// src/lib/mcp/tela-html.generated.ts por scripts/gerar-tela-mcp.mjs.
//
// Ações (aprovar, reprovar, mover, tarefa, enviar) são ferramentas SÓ-DA-TELA.
// Nas telas de consulta pedem 2 cliques (armar → confirmar). No QUADRO que o
// Claude prepara a partir do chat (preparar_*) e no compositor, o quadro já é
// a confirmação: 1 clique em "Confirmar"/"Enviar". Nas telas de consulta a
// chave de idempotência nasce no clique; no quadro ela vem do servidor
// (`chave_quadro`) e sobrevive a redesenho e a conversa reaberta: o mesmo
// quadro nunca executa a mesma ação 2 vezes.
// ════════════════════════════════════════════════════════════════════════

import type { App, applyDocumentTheme, applyHostFonts, applyHostStyleVariables, McpUiHostContext } from "@modelcontextprotocol/ext-apps";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

interface ModuloApps {
  App: typeof App;
  applyDocumentTheme: typeof applyDocumentTheme;
  applyHostStyleVariables: typeof applyHostStyleVariables;
  applyHostFonts: typeof applyHostFonts;
}

declare global {
  var __BAUSA_APPS__: ModuloApps;
}

type Dados = Record<string, unknown>;
type Filho = Node | string | number | null | undefined | false;
type Props = Record<string, unknown> | null;
/** `atencao`: deu certo, mas com ressalva que a pessoa precisa ler (aviso da action). */
/** `mesmaChave`: a ação pode ter rodado ou ainda estar rodando — tentar de novo só com a MESMA chave. */
type Resultado = { ok: boolean; mensagem: string; atencao?: boolean; mesmaChave?: boolean };
type TipoAviso = "ok" | "erro" | "info" | "atencao";

interface Visao {
  ferramenta: string;
  args: Dados;
  resultado: CallToolResult;
  /** Quadro já confirmado/descartado: redesenhar não devolve o botão (sem 2ª execução). */
  concluido?: { tipo: TipoAviso; mensagem: string; resumo?: string };
  /** Tentativa atual do quadro (cada erro avança; a chave de cada uma deriva de `chave_quadro`). */
  tentativa?: number;
  /** O que a pessoa abriu/escolheu nesta tela: sobrevive ao redesenho e à volta do compositor. */
  ui?: Dados;
}

interface Etapa {
  etapa: string;
  nome: string;
}

interface Sessao {
  acoes_disponiveis: boolean;
  motivo?: string;
  token?: string;
  expira_em?: string;
  etapas?: Etapa[];
  motivos_perda?: { valor: string; nome: string }[];
  link_agendamento?: string;
}

const FUSO = "America/Sao_Paulo";
const MARGEM_SESSAO_MS = 60_000;
/** Quadro preparado no chat vale 30 min: conversa reaberta dias depois não reexibe um "Confirmar" vivo. */
const VALIDADE_QUADRO_MS = 30 * 60_000;
/** Tentativas por quadro: a chave da tentativa N é `chave_quadro` com o último dígito hex = N. */
const TENTATIVAS_QUADRO = 16;
/** Quadros mantêm o mesmo DOM entre redesenhos: edição, "Aguarde…" e resultado não se perdem. */
const QUADROS = new Set(["compor_mensagem", "preparar_decisao_lead", "preparar_mudanca_etapa", "preparar_tarefa"]);
const quadrosVivos = new WeakMap<Visao, HTMLElement>();
const MENSAGEM_MIN = 5;
const MENSAGEM_MAX = 2000;
const LINK_AGENDAMENTO_PADRAO = "https://bolsaatletausa.com/agendar";
const META_FERRAMENTA = "bausa/ferramenta";
const META_ORIGEM = "bausa/origem";
/** O token da sessão vem SÓ no _meta (o texto do resultado não o carrega). */
const META_TOKEN_TELA = "bausa/tokenTela";
/** Marca local: a chamada não chegou a ter resposta (rede/timeout) — o servidor pode ter executado. */
const META_TRANSPORTE = "bausa/falhaTransporte";
/** Frase do servidor (acoes.ts) para a mesma chave ainda executando. */
const EM_ANDAMENTO = /ainda está em andamento/i;

const TITULOS: Record<string, string> = {
  buscar_leads: "Busca de leads",
  dossie_lead: "Ficha do lead",
  fila_aprovacao: "Fila de aprovação",
  resumo_pipeline: "Resumo do pipeline",
  funil_periodo: "Funil do período",
  listar_deals: "Pipeline",
  painel_executivo: "Painel executivo",
  conversa_whatsapp: "Conversa no WhatsApp",
  enviar_whatsapp: "WhatsApp enviado",
  agenda_reunioes: "Agenda de reuniões",
  tarefas_abertas: "Tarefas abertas",
  cobranca_parcelas: "Cobrança",
  marketing_cac: "Marketing e CAC",
  saude_sistema: "Saúde do sistema",
  caixa_whatsapp: "Conversas do WhatsApp",
  caixa_email: "Caixa de e-mail",
  conversa_email: "Conversa de e-mail",
  fluxos_resumo: "Fluxos",
  compor_mensagem: "Mensagem para a família",
  preparar_decisao_lead: "Confirmar decisão da fila",
  preparar_mudanca_etapa: "Confirmar mudança de etapa",
  preparar_tarefa: "Confirmar tarefa",
};

const ROTULOS: Record<string, string> = {
  ok: "OK",
  atencao: "Atenção",
  critico: "Crítico",
  info: "Info",
  pendente: "Pendente",
  aprovado: "Aprovado",
  reprovado: "Reprovado",
  em_andamento: "Em andamento",
  atrasada: "Atrasada",
  critica: "Crítica",
  alta: "Alta",
  media: "Média",
  baixa: "Baixa",
  audio: "áudio",
  image: "imagem",
  video: "vídeo",
  document: "documento",
  sticker: "figurinha",
  location: "localização",
  contact: "contato",
  reaction: "reação",
  other: "mensagem",
  recebido: "Recebido",
  enviado: "Enviado",
  entregue: "Entregue",
  aberto: "Aberto",
  nao_entregue: "Não entregue",
};
const rotulo = (v: unknown): string | null => (typeof v === "string" && v ? (ROTULOS[v] ?? v) : null);

const { App: ClasseApp, applyDocumentTheme: aplicarTema, applyHostStyleVariables: aplicarVariaveis, applyHostFonts: aplicarFontes } =
  globalThis.__BAUSA_APPS__;
const app = new ClasseApp({ name: "Easy Control", version: "2.0.0" }, {}, { autoResize: true });
const raiz = document.getElementById("app") as HTMLElement;
const pilha: Visao[] = [];
let argsIniciais: Dados = {};
let origemEngine: string | null = null;
let sessao: Sessao | null = null;
let aviso: { tipo: TipoAviso; texto: string } | null = null;

// ─── DOM ────────────────────────────────────────────────────────────────

function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props, ...filhos: Filho[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [chave, valor] of Object.entries(props ?? {})) {
    if (valor === undefined || valor === null || valor === false) continue;
    if (chave.startsWith("on") && typeof valor === "function") el.addEventListener(chave.slice(2), valor as EventListener);
    else if (chave === "class") el.className = String(valor);
    else if (chave === "value") (el as unknown as { value: string }).value = String(valor);
    else el.setAttribute(chave, valor === true ? "" : String(valor));
  }
  for (const f of filhos) {
    if (f === null || f === undefined || f === false) continue;
    el.append(f instanceof Node ? f : String(f));
  }
  return el;
}

const texto = (v: unknown): string => (v === null || v === undefined || v === "" ? "—" : String(v));
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const lista = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const obj = (v: unknown): Dados => (v && typeof v === "object" ? (v as Dados) : {});

function moeda(v: unknown): string {
  const n = num(v);
  return n === null ? "—" : new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 }).format(n);
}

function dataHora(v: unknown): string {
  if (typeof v !== "string" || !v) return "—";
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T12:00:00Z` : v);
  if (Number.isNaN(d.getTime())) return v;
  const soData = /^\d{4}-\d{2}-\d{2}$/.test(v);
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: FUSO,
    day: "2-digit",
    month: "2-digit",
    year: soData ? "numeric" : undefined,
    hour: soData ? undefined : "2-digit",
    minute: soData ? undefined : "2-digit",
  }).format(d);
}

function chipClasse(classe: unknown): HTMLElement | null {
  if (typeof classe !== "string" || !classe) return null;
  const mapa: Record<string, string> = { QUENTE: "chip-quente", MORNO: "chip-morno", FRIO: "chip-frio" };
  return h("span", { class: `chip ${mapa[classe] ?? ""}` }, classe);
}

function chip(textoChip: unknown, tipo = ""): HTMLElement | null {
  if (textoChip === null || textoChip === undefined || textoChip === "") return null;
  return h("span", { class: `chip ${tipo}` }, String(textoChip));
}

function kpi(rotulo: string, valor: string, nota?: string): HTMLElement {
  return h("div", { class: "kpi" }, h("div", { class: "kpi-rotulo" }, rotulo), h("div", { class: "kpi-valor" }, valor), nota ? h("div", { class: "kpi-nota" }, nota) : null);
}

function barras(itens: { rotulo: string; valor: number }[]): HTMLElement {
  const max = Math.max(1, ...itens.map((i) => i.valor));
  return h(
    "div",
    { class: "barras" },
    ...itens.map((i) =>
      h(
        "div",
        { class: "barra" },
        h("span", { class: "barra-rotulo", title: i.rotulo }, i.rotulo),
        h("span", { class: "barra-trilho", "aria-hidden": "true" }, h("span", { class: "barra-preenchida", style: `width:${Math.round((i.valor / max) * 100)}%` })),
        h("span", { class: "barra-valor" }, i.valor),
      ),
    ),
  );
}

function vazio(mensagem: string): HTMLElement {
  return h("p", { class: "vazio" }, mensagem);
}

function itemClicavel(rotuloAcessivel: string, aoClicar: () => void, ...filhos: Filho[]): HTMLElement {
  return h(
    "li",
    {
      class: "item item-clicavel",
      tabindex: "0",
      role: "button",
      "aria-label": rotuloAcessivel,
      onclick: aoClicar,
      onkeydown: (e: KeyboardEvent) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          aoClicar();
        }
      },
    },
    ...filhos,
  );
}

// ─── Ponte com o servidor ───────────────────────────────────────────────

function textoDe(r: CallToolResult): string {
  const bloco = r.content?.find((c) => c.type === "text");
  return bloco && "text" in bloco ? bloco.text : "";
}

function dadosDe(r: CallToolResult): Dados | null {
  try {
    return obj(JSON.parse(textoDe(r)));
  } catch {
    return null;
  }
}

function ferramentaDe(r: CallToolResult, padrao?: string): string {
  const meta = obj(r._meta);
  if (typeof meta[META_ORIGEM] === "string") origemEngine = meta[META_ORIGEM] as string;
  if (typeof meta[META_FERRAMENTA] === "string") return meta[META_FERRAMENTA] as string;
  return padrao ?? app.getHostContext()?.toolInfo?.tool.name ?? "";
}

function novaChave(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function chamar(nome: string, args: Dados): Promise<CallToolResult> {
  try {
    return await app.callServerTool({ name: nome, arguments: args });
  } catch (e) {
    return {
      content: [{ type: "text", text: e instanceof Error ? e.message : "Falha na comunicação com o Engine." }],
      isError: true,
      _meta: { [META_TRANSPORTE]: true },
    };
  }
}

let sessaoPendente: Promise<Sessao> | null = null;

function obterSessao(forcar = false): Promise<Sessao> {
  const valida = sessao && Date.parse(sessao.expira_em ?? "") - Date.now() > MARGEM_SESSAO_MS;
  if (!forcar && sessao && valida) return Promise.resolve(sessao);
  if (!forcar && sessaoPendente) return sessaoPendente;
  sessaoPendente = buscarSessao().finally(() => {
    sessaoPendente = null;
  });
  return sessaoPendente;
}

async function buscarSessao(): Promise<Sessao> {
  const r = await chamar("abrir_sessao_tela", {});
  const d = dadosDe(r);
  const token = obj(r._meta)[META_TOKEN_TELA];
  if (r.isError || !d) return { acoes_disponiveis: false, motivo: textoDe(r) || "Ações indisponíveis nesta conexão." };
  const nova = d as unknown as Sessao;
  if (nova.acoes_disponiveis && typeof token !== "string") {
    return { ...nova, acoes_disponiveis: false, motivo: "O Claude não repassou a sessão da tela — ações indisponíveis nesta janela." };
  }
  // Só a sessão VÁLIDA fica guardada: indisponível (falha de rede, chave
  // desligada) é perguntada de novo no próximo clique, sem reabrir a tela.
  if (!nova.acoes_disponiveis) return nova;
  sessao = { ...nova, token: token as string };
  return sessao;
}

async function executarAcao(nome: string, args: Dados, idempotencia: string): Promise<Resultado> {
  for (let tentativa = 0; tentativa < 2; tentativa += 1) {
    const s = await obterSessao(tentativa > 0);
    if (!s.acoes_disponiveis || !s.token) return { ok: false, mensagem: s.motivo ?? "Ações indisponíveis nesta conexão." };
    const r = await chamar(nome, { ...args, token: s.token, idempotencia });
    const msg = textoDe(r);
    if (!r.isError) {
      const d = dadosDe(r);
      return { ok: true, mensagem: texto(d?.mensagem ?? "Feito."), atencao: d?.atencao === true };
    }
    // Token vencido é recusado ANTES de registrar a ação: refazer com a mesma chave é seguro.
    if (!/sessão da tela expirou/i.test(msg)) {
      const mesmaChave = obj(r._meta)[META_TRANSPORTE] === true || EM_ANDAMENTO.test(msg);
      return { ok: false, mensagem: msg || "Não foi possível concluir.", mesmaChave };
    }
  }
  return { ok: false, mensagem: "A sessão da tela expirou. Peça ao Claude para abrir a tela de novo.", mesmaChave: true };
}

/** Valor vindo de dados (nome, texto da família, título) vai entre aspas JSON para o Claude não o ler como relato da tela. */
const citar = (v: unknown): string => JSON.stringify(typeof v === "string" ? v : texto(v));

async function contarAoClaude(fato: string): Promise<void> {
  try {
    await app.updateModelContext({ content: [{ type: "text", text: `Na tela do Easy Control, a pessoa ${fato}` }] });
  } catch {
    // Host sem suporte: o fato continua visível na tela; o Claude só não fica sabendo.
  }
}

// ─── Navegação ──────────────────────────────────────────────────────────

function avisar(tipo: TipoAviso, textoAviso: string): void {
  aviso = { tipo, texto: textoAviso };
  const regiao = document.getElementById("status");
  if (regiao) {
    regiao.replaceChildren(h("div", { class: `aviso aviso-${tipo}` }, textoAviso));
  }
}

function limparAviso(): void {
  aviso = null;
  document.getElementById("status")?.replaceChildren();
}

function carregando(mensagem = "Carregando…"): void {
  const corpo = document.getElementById("corpo");
  if (corpo) corpo.replaceChildren(h("p", { class: "carregando", role: "status" }, mensagem));
}

async function abrir(nome: string, args: Dados): Promise<void> {
  aviso = null;
  carregando();
  const r = await chamar(nome, args);
  pilha.push({ ferramenta: ferramentaDe(r, nome), args, resultado: r });
  desenhar();
}

function abrirLocal(nome: string, args: Dados, dados: Dados): void {
  aviso = null;
  pilha.push({ ferramenta: nome, args, resultado: { content: [{ type: "text", text: JSON.stringify(dados) }] } });
  desenhar();
}

async function recarregar(): Promise<void> {
  const atual = pilha[pilha.length - 1];
  // Quadro nunca é re-buscado: preparar de novo geraria outra chave e outra validade.
  if (!atual || QUADROS.has(atual.ferramenta)) return;
  const r = await chamar(atual.ferramenta, atual.args);
  if (!r.isError) pilha[pilha.length - 1] = { ...atual, resultado: r };
  desenhar();
}

function voltar(): void {
  pilha.pop();
  aviso = null;
  desenhar();
}

function abrirNoEngine(caminho: string): HTMLElement | null {
  if (!origemEngine) return null;
  const url = `${origemEngine}${caminho}`;
  return h("button", { class: "link", type: "button", onclick: () => void app.openLink({ url }) }, "Abrir no Engine ↗");
}

// ─── Botões de ação (2 cliques) ─────────────────────────────────────────

interface OpcoesBotao {
  rotulo: string;
  confirmar: string;
  classe?: string;
  validar?: () => string | null;
  executar: (idempotencia: string) => Promise<Resultado>;
  aoConcluir?: (r: Resultado) => void;
  /** Rótulo final: o botão fica travado depois do sucesso (envio, tarefa) — sem 2º envio por engano. */
  concluido?: string;
  /** Quadro de confirmação (o próprio quadro é o "tem certeza?"): executa no 1º clique. */
  umClique?: boolean;
  /** Chave estável do quadro (em vez de uma nova por clique). */
  chave?: () => string | null;
  /** Clique aceito: trava o quadro (campos, abas, Descartar) antes de executar. */
  aoIniciar?: () => void;
  /** Falhou: destrava para corrigir e tentar de novo. */
  aoFalhar?: (r: Resultado) => void;
}

function botaoAcao(o: OpcoesBotao): HTMLElement {
  let chave: string | null = null;
  const botao = h("button", { type: "button", class: o.classe ?? "" }, o.rotulo);
  const cancelar = h("button", { type: "button", class: "link", hidden: true }, "Cancelar");
  const desarmar = () => {
    chave = null;
    botao.textContent = o.rotulo;
    botao.className = o.classe ?? "";
    botao.disabled = false;
    cancelar.hidden = true;
  };
  const armar = () => {
    botao.textContent = o.confirmar;
    botao.className = "armado";
    cancelar.hidden = false;
    botao.focus();
  };
  cancelar.addEventListener("click", desarmar);
  botao.addEventListener("click", async () => {
    if (!chave) {
      const erro = o.validar?.() ?? null;
      if (erro) return avisar("erro", erro);
      const fixa = o.chave ? o.chave() : novaChave();
      if (!fixa) return avisar("erro", "Muitas tentativas neste quadro. Peça ao Claude para preparar de novo.");
      chave = fixa;
      limparAviso();
      if (!o.umClique) return armar();
    }
    botao.disabled = true;
    cancelar.hidden = true;
    botao.textContent = "Aguarde…";
    o.aoIniciar?.();
    const r = await o.executar(chave);
    avisar(!r.ok ? "erro" : r.atencao ? "atencao" : "ok", r.mensagem);
    if (r.ok && o.concluido) {
      botao.textContent = o.concluido;
      botao.className = o.classe ?? "";
    } else {
      desarmar();
    }
    if (r.ok) o.aoConcluir?.(r);
    else o.aoFalhar?.(r);
  });
  return h("span", { class: "acoes" }, botao, cancelar);
}

function nomeEtapa(etapa: unknown): string {
  if (typeof etapa !== "string" || !etapa) return "—";
  return sessao?.etapas?.find((e) => e.etapa === etapa)?.nome ?? etapa.replace(/_/g, " ");
}

// ─── Formulários de ação ────────────────────────────────────────────────

function formMoverDeal(dealId: string, etapaAtual: unknown, atleta: string): HTMLElement {
  const area = h("div", { class: "form" }, h("p", { class: "carregando" }, "Carregando etapas…"));
  void obterSessao().then((s) => {
    if (!s.acoes_disponiveis) return area.replaceChildren(h("div", { class: "aviso aviso-info" }, texto(s.motivo)));
    const etapas = s.etapas ?? [];
    const sel = h("select", { id: "mover-etapa" }, ...etapas.map((e) => h("option", { value: e.etapa, selected: e.etapa === etapaAtual }, e.nome)));
    const motivo = h("textarea", { id: "mover-motivo", rows: "2", maxlength: "500", placeholder: "Obrigatório ao voltar etapa", style: "min-height:4rem" });
    const motivoPerda = h("select", { id: "mover-perda" }, ...(s.motivos_perda ?? []).map((m) => h("option", { value: m.valor }, m.nome)));
    const detalhe = h("input", { id: "mover-detalhe", maxlength: "500", placeholder: "O que aconteceu?" });
    const blocoPerda = h("div", { class: "form", hidden: sel.value !== "perdido" },
      h("div", { class: "campo" }, h("label", { for: "mover-perda" }, "Motivo da perda"), motivoPerda),
      h("div", { class: "campo" }, h("label", { for: "mover-detalhe" }, "Detalhe da perda"), detalhe),
    );
    sel.addEventListener("change", () => (blocoPerda.hidden = sel.value !== "perdido"));
    area.replaceChildren(
      h("div", { class: "campo" }, h("label", { for: "mover-etapa" }, "Nova etapa"), sel),
      h("div", { class: "campo" }, h("label", { for: "mover-motivo" }, "Motivo (opcional)"), motivo),
      blocoPerda,
      botaoAcao({
        rotulo: "Mover deal",
        confirmar: "Confirmar mudança de etapa",
        classe: "primario",
        validar: () => (sel.value === etapaAtual ? "O deal já está nessa etapa." : sel.value === "perdido" && detalhe.value.trim().length < 3 ? "Descreva o motivo da perda." : null),
        executar: (idem) =>
          executarAcao("acao_mover_deal", {
            deal_id: dealId,
            nova_etapa: sel.value,
            motivo: motivo.value.trim() || undefined,
            motivo_perda: sel.value === "perdido" ? motivoPerda.value : undefined,
            detalhe_perda: sel.value === "perdido" ? detalhe.value.trim() : undefined,
          }, idem),
        aoConcluir: () => {
          void contarAoClaude(`moveu o deal de ${citar(atleta)} para ${citar(nomeEtapa(sel.value))}.`);
          void recarregar();
        },
      }),
    );
  });
  return area;
}

function formTarefa(dealId: string | null, atleta: string): HTMLElement {
  const amanha = new Date(Date.now() + 86_400_000);
  amanha.setHours(9, 0, 0, 0);
  const local = new Date(amanha.getTime() - amanha.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  const titulo = h("input", { id: "tarefa-titulo", maxlength: "200", value: atleta ? `Falar com a família de ${atleta}` : "" });
  const prazo = h("input", { id: "tarefa-prazo", type: "datetime-local", value: local });
  const prioridade = h("select", { id: "tarefa-prioridade" },
    h("option", { value: "media" }, "Média"), h("option", { value: "alta" }, "Alta"), h("option", { value: "critica" }, "Crítica"), h("option", { value: "baixa" }, "Baixa"));
  return h("div", { class: "form" },
    h("div", { class: "campo" }, h("label", { for: "tarefa-titulo" }, "Tarefa"), titulo),
    h("div", { class: "duas-colunas" },
      h("div", { class: "campo" }, h("label", { for: "tarefa-prazo" }, "Prazo"), prazo),
      h("div", { class: "campo" }, h("label", { for: "tarefa-prioridade" }, "Prioridade"), prioridade),
    ),
    botaoAcao({
      rotulo: "Criar tarefa",
      confirmar: "Confirmar tarefa",
      concluido: "Tarefa criada ✓",
      classe: "primario",
      validar: () => (titulo.value.trim().length < 3 ? "Dê um título à tarefa." : !prazo.value ? "Informe o prazo." : null),
      executar: (idem) =>
        executarAcao("acao_criar_tarefa", {
          titulo: titulo.value.trim(),
          prazo: new Date(prazo.value).toISOString(),
          prioridade: prioridade.value,
          deal_id: dealId ?? undefined,
        }, idem),
      aoConcluir: () => void contarAoClaude(`criou a tarefa ${citar(titulo.value.trim())}.`),
    }),
  );
}

function botoesDecisao(leadId: string, atleta: string, aoConcluir: () => void): HTMLElement {
  const motivo = h("input", { maxlength: "500", placeholder: "Motivo da reprovação (opcional)", "aria-label": "Motivo da reprovação" });
  const decidir = (sem: boolean) => (idem: string) => executarAcao("acao_aprovar_lead", { lead_id: leadId, sem_mensagem_automatica: sem }, idem);
  return h("div", { class: "form" },
    h("div", { class: "acoes" },
      botaoAcao({ rotulo: "Aprovar", confirmar: "Confirmar aprovação", classe: "primario", executar: decidir(false),
        aoConcluir: (r) => { void contarAoClaude(`aprovou o lead ${citar(atleta)}. Resultado do Engine: ${citar(r.mensagem)}`); aoConcluir(); } }),
      botaoAcao({ rotulo: "Aprovar sem mensagem", confirmar: "Confirmar sem mensagem", executar: decidir(true),
        aoConcluir: (r) => { void contarAoClaude(`aprovou o lead ${citar(atleta)} sem mensagem automática. Resultado do Engine: ${citar(r.mensagem)}`); aoConcluir(); } }),
      botaoAcao({ rotulo: "Reprovar", confirmar: "Confirmar reprovação", classe: "perigo",
        executar: (idem) => executarAcao("acao_reprovar_lead", { lead_id: leadId, motivo: motivo.value.trim() || undefined }, idem),
        aoConcluir: () => { void contarAoClaude(`reprovou o lead ${citar(atleta)}.`); aoConcluir(); } }),
    ),
    motivo,
  );
}

// ─── Telas ──────────────────────────────────────────────────────────────

function telaBusca(d: Dados): HTMLElement {
  const leads = lista<Dados>(d.leads);
  if (leads.length === 0) return vazio("Nenhum lead encontrado.");
  return h("div", { class: "form" },
    h("p", { class: "subtitulo" }, `${texto(d.total)} encontrado(s)`),
    h("ul", { class: "lista" }, ...leads.map((l) =>
      itemClicavel(`Abrir ficha de ${texto(l.atleta)}`, () => void abrir("dossie_lead", { id: l.id }),
        h("div", { class: "item-topo" }, h("span", { class: "item-titulo" }, texto(l.atleta)), chipClasse(l.classe_ia)),
        h("div", { class: "item-sub" }, `Resp.: ${texto(l.responsavel)}`),
        h("div", { class: "chips" }, chip(l.aprovacao, l.aprovacao === "pendente" ? "chip-morno" : ""), chip(l.etapa_deal ? nomeEtapa(l.etapa_deal) : null, "chip-info"), chip(l.onde_esta)),
      ))),
  );
}

function linhaInfo(rotulo: string, valor: unknown): HTMLElement {
  return h("div", { class: "item-sub" }, h("strong", null, `${rotulo}: `), texto(valor));
}

function telaLead(d: Dados): HTMLElement {
  const id = String(d.id ?? "");
  const atleta = texto(d.athlete_name);
  const dealId = typeof d.pipeline_deal_id === "string" ? d.pipeline_deal_id : null;
  const pendente = d.aprovacao_status === "pendente" && (d.qualification_classification === "QUENTE" || d.qualification_classification === "MORNO");
  const painelAcao = h("div", { class: "form" });
  const mostrar = (el: HTMLElement) => painelAcao.replaceChildren(el);
  const local = (Array.isArray(d.address_city) ? "" : [d.address_city, d.address_state].filter(Boolean).join("/")) || null;
  return h("div", { class: "form" },
    h("section", { class: "cartao" },
      h("div", { class: "item-topo" }, h("span", { class: "item-titulo", style: "font-size:1rem" }, atleta), chipClasse(d.qualification_classification)),
      h("div", { class: "item-sub" }, `Responsável: ${texto(d.guardian_name)} · ${texto(d.guardian_profession)}`),
      h("div", { class: "chips", style: "margin-top:0.375rem" },
        chip(num(d.score_financeiro) !== null ? `Score ${d.score_financeiro}` : null),
        chip(d.aprovacao_status ? `Aprovação: ${rotulo(d.aprovacao_status) ?? d.aprovacao_status}` : null, d.aprovacao_status === "pendente" ? "chip-morno" : d.aprovacao_status === "aprovado" ? "chip-ok" : ""),
        chip(d.pipeline_stage ? nomeEtapa(d.pipeline_stage) : null, "chip-info"),
        chip(d.timing_status && d.timing_status !== "ideal" ? `Timing: ${d.timing_status}` : null, "chip-alerta"),
        chip(d.meeting_scheduled === true ? "Reunião marcada" : null, "chip-ok"),
      ),
      abrirNoEngine(`/leads?lead=${encodeURIComponent(id)}`),
    ),
    pendente ? h("section", { class: "cartao" }, h("h2", null, "Decisão da fila"), botoesDecisao(id, atleta, () => void recarregar())) : null,
    h("section", { class: "cartao" },
      h("h2", null, "Ações"),
      h("div", { class: "acoes" },
        h("button", { type: "button", onclick: () => abrirCompositor(d, "whatsapp") }, "WhatsApp"),
        h("button", { type: "button", onclick: () => abrirCompositor(d, "email") }, "E-mail"),
        h("button", { type: "button", onclick: () => void abrir("conversa_whatsapp", { lead_id: id }) }, "Ver conversa"),
        dealId ? h("button", { type: "button", onclick: () => mostrar(formMoverDeal(dealId, d.pipeline_stage, atleta)) }, "Mudar etapa") : null,
        h("button", { type: "button", onclick: () => mostrar(formTarefa(dealId, atleta)) }, "Criar tarefa"),
      ),
      painelAcao,
    ),
    h("section", { class: "cartao" },
      h("h2", null, "Análise da IA"),
      h("p", { class: "texto-longo", style: "margin:0" }, texto(d.qualification_reason)),
    ),
    h("section", { class: "cartao duas-colunas" },
      h("div", null,
        linhaInfo("Faixa de investimento", d.investment_range), linhaInfo("Idade", d.age), linhaInfo("Série", d.school_year),
        linhaInfo("Posição", d.position), linhaInfo("Inglês", d.english_level), linhaInfo("Cidade", local)),
      h("div", null,
        linhaInfo("WhatsApp", d.guardian_whatsapp ?? d.athlete_whatsapp), linhaInfo("E-mail", d.guardian_email ?? d.email),
        linhaInfo("Recebido em", dataHora(d.submitted_at)), linhaInfo("Origem", d.utm_source)),
    ),
  );
}

function abrirCompositor(d: Dados, canal: "whatsapp" | "email"): void {
  abrirLocal("compor_mensagem", {}, {
    lead_id: d.id,
    atleta: d.athlete_name,
    responsavel: d.guardian_name,
    canal,
    whatsapp_destino: d.guardian_whatsapp ?? d.athlete_whatsapp ?? null,
    email_destino: d.guardian_email ?? d.email ?? null,
    rascunho: { mensagem: "", assunto: null },
    preparado_em: new Date().toISOString(),
    chave_quadro: novaChave(),
  });
}

function telaFila(d: Dados): HTMLElement {
  const leads = lista<Dados>(d.leads);
  if (leads.length === 0) return vazio("Fila vazia: nenhum lead aguardando decisão.");
  return h("div", { class: "form" },
    h("p", { class: "subtitulo" }, `${texto(d.total_na_fila)} aguardando decisão`),
    h("ul", { class: "lista" }, ...leads.map((l) => {
      const atleta = texto(l.athlete_name);
      return h("li", { class: "item" },
        h("div", { class: "item-topo" }, h("span", { class: "item-titulo" }, atleta), chipClasse(l.qualification_classification), chip(num(l.score_financeiro) !== null ? `Score ${l.score_financeiro}` : null)),
        h("div", { class: "item-sub" }, `${texto(l.guardian_name)} · ${texto(l.guardian_profession)} · ${texto(l.investment_range)}`),
        h("p", { class: "texto-longo clamp", style: "margin:0" }, texto(l.qualification_reason)),
        h("div", { class: "item-meta" }, `Recebido em ${dataHora(l.submitted_at)}`),
        botoesDecisao(String(l.id), atleta, () => void recarregar()),
        h("button", { type: "button", class: "link", onclick: () => void abrir("dossie_lead", { id: l.id }) }, "Ver ficha completa"),
      );
    })),
  );
}

function telaPipeline(d: Dados): HTMLElement {
  const colunas = lista<Dados>(d.colunas);
  if (colunas.length === 0) return vazio("Pipeline vazio.");
  let atual = Math.max(0, colunas.findIndex((c) => lista(c.deals).length > 0));
  const abas = h("div", { class: "abas", role: "tablist", "aria-label": "Colunas do pipeline" });
  const corpo = h("div", { role: "tabpanel" });
  const pintar = () => {
    abas.replaceChildren(...colunas.map((c, i) =>
      h("button", { type: "button", role: "tab", "aria-selected": i === atual ? "true" : "false", class: `aba ${i === atual ? "ativo" : ""}`, onclick: () => { atual = i; pintar(); } },
        `${texto(c.nome)} · ${texto(c.total)}`)));
    const deals = lista<Dados>(colunas[atual]?.deals);
    const total = num(colunas[atual]?.total) ?? 0;
    corpo.replaceChildren(deals.length === 0
      ? vazio(total > 0 ? `${total} deal(s) encerrado(s) nesta coluna.` : "Nenhum deal nesta coluna.")
      : h("ul", { class: "lista" }, ...deals.map((deal) => cardDeal(deal))));
  };
  pintar();
  return h("div", { class: "form" }, abas, corpo, d.leitura_truncada ? h("div", { class: "aviso aviso-info" }, "Leitura parcial: há mais deals do que o limite.") : null);
}

function cardDeal(deal: Dados): HTMLElement {
  const hoje = new Date().toISOString().slice(0, 10);
  const prazo = typeof deal.prazo_proxima_acao === "string" ? deal.prazo_proxima_acao : null;
  const atrasada = Boolean(prazo && prazo.slice(0, 10) < hoje);
  const filhos: Filho[] = [
    h("div", { class: "item-topo" }, h("span", { class: "item-titulo" }, texto(deal.atleta)), chipClasse(deal.classe_ia)),
    h("div", { class: "item-sub" }, `Resp.: ${texto(deal.responsavel)}`),
    deal.proxima_acao ? h("div", { class: "item-sub" }, `Próxima ação: ${texto(deal.proxima_acao)} `, chip(prazo ? dataHora(prazo) : null, atrasada ? "chip-alerta" : "")) : null,
    h("div", { class: "chips" }, chip(num(deal.valor_estimado) !== null ? moeda(deal.valor_estimado) : null), chip(deal.reuniao_em ? `Reunião ${dataHora(deal.reuniao_em)}` : null, "chip-info")),
  ];
  return typeof deal.lead_id === "string"
    ? itemClicavel(`Abrir ficha de ${texto(deal.atleta)}`, () => void abrir("dossie_lead", { id: deal.lead_id }), ...filhos)
    : h("li", { class: "item" }, ...filhos);
}

function telaResumoPipeline(d: Dados): HTMLElement {
  const etapas = lista<Dados>(d.etapas);
  return h("div", { class: "form" },
    h("div", { class: "kpis" },
      kpi("Conversão", num(d.taxa_conversao_pct) === null ? "—" : `${d.taxa_conversao_pct}%`, texto(d.base_da_taxa)),
      kpi("Contratos ganhos", texto(d.contratos_ganhos)),
      kpi("Perdidos", texto(d.perdidos), `+${texto(d.perdidos_por_timing_fora_da_taxa)} por timing (fora da taxa)`),
      kpi("Deals", texto(d.total_deals)),
    ),
    h("section", { class: "cartao" }, h("h2", null, "Deals por etapa"), barras(etapas.map((e) => ({ rotulo: texto(e.nome), valor: num(e.quantidade) ?? 0 })))),
  );
}

function telaFunil(d: Dados): HTMLElement {
  const classes = obj(d.por_classe_ia);
  return h("div", { class: "form" },
    h("p", { class: "subtitulo" }, `Últimos ${texto(d.periodo_dias)} dias`),
    h("section", { class: "cartao" }, h("h2", null, "Funil"), barras([
      { rotulo: "Cadastros", valor: num(d.cadastros_recebidos) ?? 0 },
      { rotulo: "Quentes", valor: num(classes.QUENTE) ?? 0 },
      { rotulo: "Mornos", valor: num(classes.MORNO) ?? 0 },
      { rotulo: "Aprovados", valor: num(d.aprovados_no_periodo) ?? 0 },
      { rotulo: "Reuniões", valor: num(d.reunioes_detectadas_no_periodo) ?? 0 },
      { rotulo: "Contratos", valor: num(d.contratos_assinados_no_periodo) ?? 0 },
    ])),
    h("div", { class: "kpis" },
      kpi("Frios", texto(classes.FRIO)), kpi("Incompletos", texto(classes.INCOMPLETO)), kpi("Inválidos", texto(classes.INVALIDO)), kpi("Reprovados", texto(d.reprovados_no_periodo))),
  );
}

function telaPainel(d: Dados): HTMLElement {
  const alertas = obj(d.alertas);
  const proximas = lista<Dados>(d.proximas_acoes);
  const rotulosAlerta: Record<string, string> = {
    deals_sem_proxima_acao_48h: "Deals sem próxima ação há 48h",
    parcelas_atrasadas: "Parcelas atrasadas",
    familias_em_crise: "Famílias em crise",
    propostas_sem_followup_48h: "Propostas sem follow-up há 48h",
    documentos_urgentes: "Documentos urgentes",
  };
  return h("div", { class: "form" },
    h("div", { class: "kpis" },
      kpi("Receita do mês", moeda(d.receita_recebida_mes)),
      kpi("Pipeline em aberto", moeda(d.pipeline_em_aberto)),
      kpi("Conversão", num(d.taxa_conversao_pct) === null ? "—" : `${d.taxa_conversao_pct}%`, texto(d.base_da_taxa)),
      kpi("Deals ativos", texto(d.deals_ativos)),
      kpi("Fila de aprovação", texto(d.leads_na_fila_de_aprovacao)),
      kpi("Famílias em risco", texto(d.familias_em_risco), `de ${texto(d.familias_ativas)} ativas`),
    ),
    h("div", { class: "acoes" },
      h("button", { type: "button", onclick: () => void abrir("fila_aprovacao", {}) }, "Abrir fila"),
      h("button", { type: "button", onclick: () => void abrir("listar_deals", {}) }, "Abrir pipeline"),
      h("button", { type: "button", onclick: () => void abrir("tarefas_abertas", {}) }, "Tarefas"),
    ),
    h("section", { class: "cartao" }, h("h2", null, "Alertas"),
      h("ul", { class: "lista" }, ...Object.entries(rotulosAlerta).map(([k, rotulo]) =>
        h("li", { class: "item-topo" }, h("span", { class: "item-titulo", style: "font-weight:500" }, rotulo), chip(texto(alertas[k]), (num(alertas[k]) ?? 0) > 0 ? "chip-alerta" : "chip-ok"))))),
    h("section", { class: "cartao" }, h("h2", null, "Próximas ações"),
      proximas.length === 0 ? vazio("Nada vencendo nos próximos dias.") :
        h("ul", { class: "lista" }, ...proximas.map((a) =>
          h("li", { class: "item" }, h("div", { class: "item-topo" }, h("span", { class: "item-titulo" }, texto(a.atleta)), chip(dataHora(a.prazo), a.atrasada ? "chip-alerta" : "")), h("div", { class: "item-sub" }, texto(a.acao)))))),
  );
}

// ─── Conversa do WhatsApp: recebeu? leu? respondeu? ────────────────────

/** Esperas (s) entre as buscas automáticas: rápido no começo, para em ~5 min. */
const ESPERAS_S = [3, 4, 5, 6, 8, 10, 15, 20, 30, 30, 60, 60, 60];
/** Mensagem de dias atrás não muda enquanto a pessoa olha: aí só o botão Atualizar. */
const ACOMPANHAR_ATE_MS = 24 * 3_600_000;
/** Conversa do chat reaberta depois: busca de novo antes de mostrar "ainda não". */
const DADO_VELHO_MS = 60_000;
/** O WhatsApp carimba a mensagem antes de o envio responder ao Engine. */
const FOLGA_ENVIO_MS = 5 * 60_000;
const FOLGA_FIM_PX = 24;

const TIQUE_1 = '<svg viewBox="0 0 16 11" width="16" height="11" aria-hidden="true"><path d="M3.5 6l3 3 6-7.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const TIQUE_2 = '<svg viewBox="0 0 16 11" width="16" height="11" aria-hidden="true"><path d="M1 6l3 3 6-7.5M7.5 8.5l.5.5 6-7.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const TIQUES: Record<string, { svg: string; classe: string; nome: string }> = {
  enviada: { svg: TIQUE_1, classe: "", nome: "Enviada" },
  aguardando_entrega: { svg: TIQUE_1, classe: "", nome: "Enviada, sem confirmação de entrega" },
  entregue: { svg: TIQUE_2, classe: "", nome: "Recebeu" },
  lida: { svg: TIQUE_2, classe: "tique-lida", nome: "Leu" },
  respondida: { svg: TIQUE_2, classe: "tique-lida", nome: "Respondeu depois" },
};

function tique(situacao: unknown): HTMLElement | null {
  const t = TIQUES[String(situacao)];
  if (!t) return null;
  const el = h("span", { class: `tique ${t.classe}`, title: t.nome });
  el.innerHTML = t.svg; // desenho fixo daqui de cima, nunca texto de mensagem
  el.append(h("span", { class: "sr" }, t.nome));
  return el;
}

/** "Mariana - Resp - Pedro" → MP seria outra pessoa: as iniciais são só de quem fala. */
function avatar(nome: unknown): HTMLElement {
  const palavras = String(nome ?? "").split(" - ")[0].split(/\s+/).filter((p) => /^\p{L}/u.test(p));
  const letras = palavras.length > 1 ? palavras[0][0] + palavras[palavras.length - 1][0] : (palavras[0]?.[0] ?? "#");
  return h("span", { class: "avatar", "aria-hidden": "true" }, letras.toUpperCase());
}

const diaDe = (iso: unknown): string => dataHora(iso).slice(0, 5);
const horaDe = (iso: unknown): string => (typeof iso === "string" ? dataHora(iso).slice(-5) : "");

/** Como nas listas de conversa: hoje mostra a hora, antes mostra o dia. */
const quando = (iso: unknown): string => (diaDe(iso) === diaDe(new Date().toISOString()) ? horaDe(iso) : diaDe(iso));

/** O caminho da última mensagem da equipe. `aguardando`: acabou de sair e ainda não apareceu no espelho. */
function passosEnvio(u: Dados, aguardando: boolean): HTMLElement {
  const passo = (nome: string, estado: unknown, em: unknown): HTMLElement => {
    const feito = estado === "sim";
    const detalhe = feito ? (em ? dataHora(em).replace(", ", " ") : "sim") : estado === "ainda_nao" ? (nome === "Respondeu" ? "ainda não" : "sem confirmação") : aguardando ? "aguardando" : "sem aviso";
    return h("li", { class: `passo ${feito ? "passo-feito" : ""}` },
      h("span", { class: "passo-ponto", "aria-hidden": "true" }, feito ? "✓" : ""),
      h("span", { class: "passo-nome" }, nome),
      h("span", { class: "passo-quando" }, detalhe));
  };
  return h("ol", { class: "passos", "aria-label": "Situação da última mensagem da equipe" },
    passo("Enviada", "sim", u.enviada_em),
    passo("Recebeu", u.recebeu, u.recebeu_em),
    passo("Leu", u.leu, u.leu_em),
    passo("Respondeu", u.respondeu ? "sim" : "ainda_nao", u.respondeu_em));
}

/** Por que falta um "recebeu" ou "leu": sem isso a pessoa lê "sem aviso" como "não chegou". */
function notaEnvio(d: Dados, u: Dados): string | null {
  if (u.respondeu) return null;
  if (d.avisos_entrega === "indisponiveis") return "Não deu para ler os avisos de entrega agora. Toque em Atualizar.";
  if (d.avisos_entrega === "parados" && Date.parse(String(u.enviada_em)) > Date.parse(String(d.ultimo_aviso_em))) {
    return `Os avisos de entrega do WhatsApp pararam de chegar em ${diaDe(d.ultimo_aviso_em)}. Por enquanto dá para ver se a pessoa respondeu.`;
  }
  if (d.avisos_entrega !== "ativos" && d.avisos_entrega !== "parados") return "O WhatsApp ainda não avisa o Easy Control quando a pessoa recebe ou lê. Por enquanto dá para ver se ela respondeu.";
  if (u.recebeu === "sem_aviso") return "Esta mensagem é de antes dos avisos de entrega: só dá para ver se a pessoa respondeu.";
  if (u.recebeu === "sim" && u.leu === "ainda_nao") return "Quem desliga a confirmação de leitura no WhatsApp nunca aparece como “Leu”.";
  return null;
}

/** Já aconteceu de a Z-API aceitar o envio e não entregar nada: silêncio aqui seria enganoso. */
const NAO_APARECEU = "Esta mensagem ainda não apareceu na conversa do WhatsApp da empresa. Confira no celular se ela saiu.";

function bolha(m: Dados): HTMLElement {
  const daEquipe = m.de === "equipe";
  return h("div", { class: `bolha ${daEquipe ? "bolha-equipe" : "bolha-familia"}` },
    h("span", { class: "sr" }, daEquipe ? "Equipe: " : "Família: "),
    m.texto ? String(m.texto) : h("em", null, `[${rotulo(m.tipo) ?? "mensagem"}]`),
    h("span", { class: "bolha-hora" }, [horaDe(m.em), m.numero].filter(Boolean).join(" · "), tique(m.situacao)));
}

function bolhasPorDia(mensagens: Dados[]): Node[] {
  const saida: Node[] = [];
  let dia = "";
  for (const m of mensagens) {
    const d = typeof m.em === "string" ? diaDe(m.em) : dia;
    if (d !== dia) saida.push(h("div", { class: "chat-dia" }, d === diaDe(new Date().toISOString()) ? "Hoje" : d));
    dia = d;
    saida.push(bolha(m));
  }
  return saida;
}

interface OpcoesConversa {
  ferramenta: "conversa_whatsapp" | "acompanhar_conversa";
  args: Dados;
  /** null = buscar já. */
  inicial: Dados | null;
  /** Mensagem que acabou de sair: aparece na hora, antes de o espelho registrar. */
  enviada?: EnvioRecente | null;
  aoMudar: (d: Dados) => void;
  acoes?: (d: Dados) => Filho[];
  /** Volta para a lista (só aparece na tela estreita). */
  aoVoltar?: () => void;
}

interface EnvioRecente {
  texto: string;
  /** null = resultado sem horário (envio repetido): vale a mensagem igual mais recente. */
  em: string | null;
}

/** O que saiu pelo compositor, por lead: a conversa aberta depois mostra esta mensagem, não a anterior. */
const enviosDaTela = new Map<string, EnvioRecente>();

const SEM_CONFIRMACAO: Dados = { enviada_em: null, recebeu: "sem_aviso", leu: "sem_aviso", respondeu: false };

/** Mensagens + o que acabou de ser enviado, enquanto o espelho não o registrou. */
function comEnvioRecente(d: Dados, enviada: EnvioRecente | null | undefined): { mensagens: Dados[]; ultimo: Dados | null; pendente: boolean } {
  const mensagens = lista<Dados>(d.mensagens);
  const ultimo = d.ultimo_envio ? obj(d.ultimo_envio) : null;
  if (!enviada) return { mensagens, ultimo, pendente: false };
  const desde = enviada.em ? Date.parse(enviada.em) - FOLGA_ENVIO_MS : 0;
  const registrada = mensagens.some((m) => m.de === "equipe" && String(m.texto ?? "").trim() === enviada.texto && Date.parse(String(m.em)) >= desde);
  // Lista cortada depois do envio: a mensagem só ficou para trás, não sumiu.
  const ficouParaTras = d.ha_mais_antigas === true && enviada.em !== null && Date.parse(String(mensagens[0]?.em)) > Date.parse(enviada.em);
  if (registrada || ficouParaTras) return { mensagens, ultimo, pendente: false };
  return {
    mensagens: [...mensagens, { de: "equipe", texto: enviada.texto, em: enviada.em, situacao: "enviada" }],
    ultimo: { ...SEM_CONFIRMACAO, enviada_em: enviada.em },
    pendente: true,
  };
}

function cabecaConversa(d: Dados, aoVoltar?: () => void): HTMLElement {
  const doAtleta = d.numero_de === "atleta" && Boolean(d.atleta);
  const nome = (doAtleta ? d.atleta : d.responsavel) ?? d.nome ?? d.atleta ?? d.nome_whatsapp ?? `Número ${texto(d.telefone)}`;
  const sub = [doAtleta ? "Atleta" : d.lead_id && d.atleta && d.atleta !== nome ? `Família de ${texto(d.atleta)}` : null, d.telefone].filter(Boolean).join(" · ");
  return h("div", { class: "conversa-cabeca" },
    aoVoltar ? h("button", { type: "button", class: "voltar so-estreito", onclick: aoVoltar, "aria-label": "Voltar para as conversas" }, "←") : null,
    avatar(nome),
    h("div", { class: "conversa-quem" }, h("div", { class: "item-titulo" }, String(nome)), h("div", { class: "item-meta" }, sub)));
}

/** Uma conversa que se atualiza sozinha por alguns minutos (e pelo botão) enquanto está na tela. */
function conversaViva(o: OpcoesConversa): HTMLElement {
  let dados = o.inicial;
  let passo = 0;
  let espera: ReturnType<typeof setTimeout> | undefined;
  let buscando = false;
  let erro: string | null = null;
  const chat = h("div", { class: "chat", role: "log", "aria-label": "Mensagens", tabindex: "0" });
  const topo = h("div", { class: "form" });
  const falha = h("div", { class: "aviso aviso-erro", role: "alert", hidden: true });
  const acoes = h("span", { class: "acoes" });
  const atualizar = h("button", { type: "button", onclick: () => { passo = 0; void buscar(); } }, "Atualizar");
  const visto = h("span", { class: "item-meta" });
  const el = h("section", { class: "conversa", tabindex: "-1", "aria-label": "Conversa" },
    topo, chat, falha, h("div", { class: "acoes conversa-rodape" }, acoes, atualizar, visto));
  let desenhado = "";
  let acoesPara = "";

  const enviada = (): EnvioRecente | null => {
    if (o.enviada) return o.enviada;
    const lead = dados?.lead_id;
    return typeof lead === "string" && dados?.responder_neste_numero !== false ? (enviosDaTela.get(lead) ?? null) : null;
  };
  /** Vale continuar buscando sozinho? Só para mensagem recente, e por alguns minutos. */
  const acompanhando = (): boolean => {
    if (passo >= ESPERAS_S.length) return false;
    const recente = enviada();
    if (recente && !recente.em) return true;
    const saidas = [recente?.em, obj(dados?.ultimo_envio).enviada_em].map((em) => Date.parse(String(em)) || 0);
    return Date.now() - Math.max(...saidas) < ACOMPANHAR_ATE_MS;
  };

  const pintarConversa = (d: Dados) => {
    const { mensagens, ultimo, pendente } = comEnvioRecente(d, enviada());
    const esperando = pendente && !erro && (!dados || buscando || acompanhando());
    const nota = !ultimo || esperando || (pendente && erro) ? null : pendente ? NAO_APARECEU : notaEnvio(d, ultimo);
    // Nada mudou desde a última busca: não mexe na rolagem nem no texto selecionado.
    const agora = JSON.stringify([dados !== null, d.aviso, mensagens, ultimo, esperando, nota]);
    if (agora === desenhado) return;
    desenhado = agora;
    const noFim = chat.scrollHeight - chat.scrollTop - chat.clientHeight <= FOLGA_FIM_PX;
    topo.replaceChildren(...[
      dados ? cabecaConversa(d, o.aoVoltar) : null,
      ultimo ? passosEnvio(ultimo, esperando) : null,
      nota ? h("p", { class: "item-meta" }, nota) : null,
      d.aviso ? h("div", { class: "aviso aviso-info" }, texto(d.aviso)) : null,
    ].filter((x): x is HTMLElement => x !== null));
    chat.replaceChildren(...(mensagens.length > 0 ? bolhasPorDia(mensagens) : [vazio(dados ? "Nenhuma mensagem com este número desde julho de 2026." : "Carregando…")]));
    if (noFim) requestAnimationFrame(() => (chat.scrollTop = chat.scrollHeight));
  };

  const pintar = () => {
    const d = dados ?? {};
    pintarConversa(d);
    falha.hidden = !erro;
    falha.textContent = erro ?? "";
    // Os botões apontam para UMA família: se o dono da conversa mudar, eles mudam junto.
    const para = JSON.stringify([d.lead_id, d.destino_resposta, d.responder_neste_numero]);
    if (dados && para !== acoesPara) {
      acoesPara = para;
      acoes.replaceChildren(...(o.acoes?.(d) ?? []).filter((x): x is HTMLElement => x instanceof HTMLElement));
    }
    atualizar.setAttribute("aria-busy", String(buscando));
    atualizar.textContent = buscando ? "Atualizando…" : "Atualizar";
    visto.textContent = typeof d.consultado_em === "string" ? `Visto às ${horaDe(d.consultado_em)}` : "";
  };

  const agendar = () => {
    clearTimeout(espera);
    if (!acompanhando()) return;
    espera = setTimeout(() => {
      if (!el.isConnected) return; // a pessoa saiu desta conversa
      passo += 1;
      void buscar();
    }, ESPERAS_S[passo] * 1000);
  };

  const buscar = async (): Promise<void> => {
    if (buscando) return;
    buscando = true;
    clearTimeout(espera);
    pintar();
    const r = await chamar(o.ferramenta, o.args);
    buscando = false;
    const novo = r.isError ? null : dadosDe(r);
    erro = novo ? null : textoDe(r) || "Não deu para atualizar a conversa.";
    if (novo) {
      dados = novo;
      o.aoMudar(novo);
      agendar(); // erro para as buscas automáticas: o botão continua lá
    }
    pintar();
  };

  pintar();
  const vistoEm = Date.parse(String(dados?.consultado_em ?? ""));
  const enviadaEm = Date.parse(String(enviada()?.em ?? "")) || 0;
  if (Date.now() - vistoEm < DADO_VELHO_MS && vistoEm >= enviadaEm) agendar();
  else setTimeout(() => void buscar());
  return el;
}

/** Botões da conversa no conector de consultas (o de envio não tem ficha nem compositor). */
function acoesDaConversa(d: Dados): Filho[] {
  if (typeof d.lead_id !== "string") return [h("span", { class: "item-meta" }, "Fora do cadastro: para responder, use /easy-whatsapp no chat.")];
  // O envio vai para o número do cadastro (responsável, senão atleta), que pode não ser o desta conversa.
  const rotuloEnvio = d.responder_neste_numero === false ? "Escrever para o responsável" : "Responder";
  return [
    h("button", { type: "button", class: "primario", onclick: () => abrirCompositor({ id: d.lead_id, athlete_name: d.atleta, guardian_name: d.responsavel, guardian_whatsapp: d.destino_resposta ?? d.telefone }, "whatsapp") }, rotuloEnvio),
    h("button", { type: "button", onclick: () => void abrir("dossie_lead", { id: d.lead_id }) }, "Ficha"),
  ];
}

function telaConversa(d: Dados, v: Visao): HTMLElement {
  return conversaViva({
    ferramenta: "conversa_whatsapp",
    args: v.args,
    inicial: d,
    aoMudar: (novo) => (v.resultado = { ...v.resultado, content: [{ type: "text", text: JSON.stringify(novo) }] }),
    acoes: acoesDaConversa,
  });
}

/** Depois do /easy-whatsapp: a conversa do número que recebeu, só com o que a tela busca (o Claude não vê). */
function telaEnvio(d: Dados, v: Visao): HTMLElement {
  const ui = (v.ui ??= {});
  const alvo = typeof v.args.lead_id === "string" ? { lead_id: v.args.lead_id } : typeof v.args.telefone === "string" ? { telefone: v.args.telefone } : null;
  return h("div", { class: "form" },
    h("div", { class: "aviso aviso-ok" }, texto(d.mensagem)),
    alvo
      ? conversaViva({
          ferramenta: "acompanhar_conversa",
          args: alvo,
          inicial: ui.conversa ? obj(ui.conversa) : null,
          enviada: typeof v.args.mensagem === "string" ? { texto: v.args.mensagem.trim(), em: typeof d.enviado_em === "string" ? d.enviado_em : null } : null,
          aoMudar: (novo) => (ui.conversa = novo),
        })
      : null,
    h("p", { class: "item-meta" }, "Para escrever de novo, use /easy-whatsapp no chat."),
  );
}

function telaAgenda(d: Dados): HTMLElement {
  const reunioes = lista<Dados>(d.reunioes);
  if (reunioes.length === 0) return vazio("Nenhuma reunião no período.");
  const bloco = (titulo: string, itens: Dados[]) => itens.length === 0 ? null : h("section", { class: "form" }, h("h2", { class: "marca" }, titulo),
    h("ul", { class: "lista" }, ...itens.map((r) => h("li", { class: "item" },
      h("div", { class: "item-topo" }, h("span", { class: "item-titulo" }, texto(r.atleta)), chip(dataHora(r.quando), "chip-info")),
      h("div", { class: "chips" }, chip(r.nome_etapa), chip(r.tem_transcricao ? "Com transcrição" : null, "chip-ok")),
      r.resumo_transcricao ? h("details", null, h("summary", null, "Resumo da reunião"), h("p", { class: "texto-longo" }, texto(r.resumo_transcricao))) : null,
      h("div", { class: "acoes" },
        typeof r.lead_id === "string" ? h("button", { type: "button", onclick: () => void abrir("dossie_lead", { id: r.lead_id }) }, "Ficha") : null,
        typeof r.link === "string" && /^https:\/\//.test(r.link) ? h("button", { type: "button", onclick: () => void app.openLink({ url: String(r.link) }) }, "Entrar na reunião ↗") : null,
      )))));
  return h("div", { class: "form" }, bloco("Próximas", reunioes.filter((r) => !r.ja_aconteceu)), bloco("Realizadas", reunioes.filter((r) => r.ja_aconteceu)));
}

function telaTarefas(d: Dados): HTMLElement {
  const tarefas = lista<Dados>(d.tarefas);
  if (tarefas.length === 0) return vazio("Nenhuma tarefa aberta.");
  return h("div", { class: "form" },
    h("p", { class: "subtitulo" }, `${texto(d.total)} aberta(s)`),
    h("ul", { class: "lista" }, ...tarefas.map((t) => h("li", { class: "item" },
      h("div", { class: "item-topo" }, h("span", { class: "item-titulo" }, texto(t.titulo)), chip(rotulo(t.prioridade), t.prioridade === "critica" || t.prioridade === "alta" ? "chip-alerta" : "")),
      h("div", { class: "chips" }, chip(t.prazo ? `Prazo ${dataHora(t.prazo)}` : "Sem prazo", t.atrasada ? "chip-alerta" : ""), chip(rotulo(t.status)), chip(t.responsavel))))),
  );
}

function telaCobranca(d: Dados): HTMLElement {
  const parcelas = lista<Dados>(d.parcelas);
  return h("div", { class: "form" },
    h("div", { class: "kpis" }, kpi("Atrasado", moeda(d.total_atrasado)), kpi("A vencer", moeda(d.total_a_vencer), `até ${dataHora(d.ate)}`), kpi("Parcelas", texto(d.total_parcelas))),
    parcelas.length === 0 ? vazio("Nenhuma parcela em aberto no período.") :
      h("ul", { class: "lista" }, ...parcelas.map((p) => h("li", { class: "item" },
        h("div", { class: "item-topo" }, h("span", { class: "item-titulo" }, texto(p.atleta)), h("strong", null, moeda(p.valor))),
        h("div", { class: "chips" }, chip(`Parcela ${texto(p.parcela)}`), chip(`Vence ${dataHora(p.vencimento)}`, p.atrasada ? "chip-alerta" : ""), chip(p.metodo)),
        typeof p.lead_id === "string" ? h("button", { type: "button", class: "link", onclick: () => void abrir("dossie_lead", { id: p.lead_id }) }, "Ver ficha") : null))),
  );
}

function telaCac(d: Dados): HTMLElement {
  const canais = lista<Dados>(d.por_canal);
  return h("div", { class: "form" },
    h("p", { class: "subtitulo" }, `Período: ${texto(d.periodo)}`),
    h("div", { class: "kpis" },
      kpi("Gasto", moeda(d.gasto_total)), kpi("Leads", texto(d.leads)), kpi("CAC por lead", moeda(d.cac_por_lead)),
      kpi("CAC lead qualificado", moeda(d.cac_por_lead_qualificado)), kpi("Clientes", texto(d.clientes)), kpi("CAC por cliente", moeda(d.cac_por_cliente))),
    canais.length ? h("section", { class: "cartao" }, h("h2", null, "Gasto por canal (R$)"), barras(canais.map((c) => ({ rotulo: texto(c.canal), valor: Math.round(num(c.gasto) ?? 0) })))) : null,
  );
}

function telaSaude(d: Dados): HTMLElement {
  const linha = (c: Dados) => h("li", { class: "item" },
    h("div", { class: "item-topo" }, h("span", { class: `status-ponto status-${texto(c.status)}`, "aria-hidden": "true" }), h("span", { class: "item-titulo" }, texto(c.titulo)), chip(rotulo(c.status), c.status === "critico" ? "chip-alerta" : c.status === "ok" ? "chip-ok" : "chip-morno")),
    h("div", { class: "item-sub" }, texto(c.resumo)),
    lista<string>(c.detalhes).length ? h("details", null, h("summary", null, "Detalhes"), h("ul", null, ...lista<string>(c.detalhes).map((x) => h("li", { class: "item-meta" }, x)))) : null);
  return h("div", { class: "form" },
    h("div", { class: "kpis" }, kpi("Críticos", texto(d.criticos)), kpi("Atenção", texto(d.atencao)), kpi("Verificado", dataHora(d.verificado_em))),
    h("section", { class: "form" }, h("h2", { class: "marca" }, "Conexões"), h("ul", { class: "lista" }, ...lista<Dados>(d.conexoes).map(linha))),
    h("section", { class: "form" }, h("h2", { class: "marca" }, "Fluxos"), h("ul", { class: "lista" }, ...lista<Dados>(d.fluxos).map(linha))),
  );
}

// ─── Caixas (WhatsApp, e-mail) e Fluxos — só visualização ──────────────

const ABAS_WHATSAPP: { chave: string; titulo: string; vazio: string }[] = [
  { chave: "todas", titulo: "Todas", vazio: "Nenhuma conversa no período." },
  { chave: "aguardando_voce", titulo: "Esperando você", vazio: "Nenhuma família esperando resposta." },
  { chave: "primeiro_contato_sem_resposta", titulo: "Nunca respondidas", vazio: "Nenhum primeiro contato sem resposta." },
  { chave: "link_respondido_sem_agendar", titulo: "Respondeu ao link, não agendou", vazio: "Ninguém nessa situação." },
  { chave: "aguardando_familia", titulo: "Esperando a família", vazio: "Nenhuma conversa esperando a família." },
];
const POR_ESTADO_MAXIMO = 100;

const porcento = (v: unknown): string | null => (num(v) === null ? null : `${String(v).replace(".", ",")}%`);

const PERIODOS_TEXTO: Record<string, string> = { "7d": "Últimos 7 dias", "30d": "Últimos 30 dias", "90d": "Últimos 90 dias", tudo: "Todo o histórico" };

/** Conversas da aba. Resultado antigo do chat (v2.3) trazia uma lista por situação, sem `conversas`. */
function conversasDaAba(d: Dados, aba: string): Dados[] {
  if (!Array.isArray(d.conversas)) return lista<Dados>(d[aba]).map((c) => ({ ...c, estado: aba }));
  const conversas = lista<Dados>(d.conversas);
  if (aba === "todas") return conversas.slice(0, num(d.recentes) ?? conversas.length);
  // Nas filas, quem espera há mais tempo vem primeiro.
  return conversas.filter((c) => (aba === "link_respondido_sem_agendar" ? c.link_respondido_sem_agendar === true : c.estado === aba)).reverse();
}

function chipDaConversa(c: Dados): HTMLElement | null {
  const dias = num(c.dias_no_estado) ?? 0;
  const ha = dias === 0 ? "" : dias === 1 ? " há 1 dia" : ` há ${dias} dias`;
  if (c.estado === "aguardando_voce") return dias >= 2 ? chip(`Esperando você${ha}`, "chip-alerta") : chip("Respondeu", "chip-ok");
  if (c.estado === "primeiro_contato_sem_resposta") return chip(`Nunca respondida${ha}`, "chip-alerta");
  if (c.situacao === "lida") return chip("Leu, não respondeu", "chip-morno");
  if (c.situacao === "entregue") return chip("Recebeu, não respondeu");
  if (c.situacao === "aguardando_entrega") return chip("Sem confirmação de entrega", "chip-morno");
  return chip(`Sem resposta${ha}`);
}

const argsDaConversa = (c: Dados): Dados | null =>
  typeof c.conversa_id === "string" ? { conversa_id: c.conversa_id } : typeof c.lead_id === "string" ? { lead_id: c.lead_id } : null;

function linhaConversa(c: Dados, aberta: boolean, aoAbrir: (args: Dados) => void): HTMLElement {
  const nome = typeof c.nome === "string" && c.nome ? c.nome : `Número ${texto(c.telefone)}`;
  const args = argsDaConversa(c);
  const previa = typeof c.previa === "string" && c.previa ? c.previa : c.tipo && c.tipo !== "text" ? `[${rotulo(c.tipo)}]` : texto(c.telefone);
  return h("li", null, h("button", { type: "button", class: "linha", "aria-current": aberta ? "true" : undefined, disabled: !args, onclick: () => { if (args) aoAbrir(args); } },
    avatar(c.nome),
    h("span", { class: "linha-corpo" },
      h("span", { class: "linha-topo" }, h("span", { class: "linha-nome" }, nome), h("span", { class: "item-meta" }, quando(c.ultima_mensagem_em))),
      h("span", { class: "linha-previa" }, tique(c.situacao), h("span", null, previa)),
      h("span", { class: "chips" }, chipDaConversa(c), chipClasse(c.classe_ia)))));
}

/** Refaz a consulta na mesma tela (busca, "ver mais"): erro não apaga o que já estava lá. */
async function trocarConsulta(v: Visao, args: Dados, ui: Dados): Promise<void> {
  avisar("info", "Buscando conversas…");
  const r = await chamar(v.ferramenta, args);
  if (r.isError) return avisar("erro", textoDe(r) || "Não deu para buscar as conversas.");
  Object.assign(v, { args, resultado: r, ui });
  aviso = null;
  desenhar();
}

function buscaConversas(d: Dados, v: Visao): HTMLElement {
  const campo = h("input", { type: "search", name: "busca", maxlength: "80", placeholder: "Nome ou número", "aria-label": "Buscar conversa por nome ou número", value: typeof d.busca === "string" ? d.busca : "" });
  const buscar = (busca: string) => void trocarConsulta(v, busca ? { busca } : {}, {});
  return h("form", { class: "busca", role: "search", onsubmit: (e: Event) => { e.preventDefault(); buscar(campo.value.trim()); } },
    campo,
    h("button", { type: "submit" }, "Buscar"),
    d.busca ? h("button", { type: "button", class: "link", onclick: () => buscar("") }, "Limpar") : null);
}

function telaCaixaWhatsapp(d: Dados, v: Visao): HTMLElement {
  const ui = (v.ui ??= {});
  const totais = obj(d.totais);
  const disponiveis = ABAS_WHATSAPP.filter((a) => a.chave in totais);
  const abas = h("div", { class: "abas", role: "group", "aria-label": "Situação das conversas" });
  const listaEl = h("div", { class: "caixa-lista" });
  const painel = h("div", { class: "caixa-conversa" });
  const caixa = h("div", { class: "caixa" }, listaEl, painel);

  const abrirConversa = (args: Dados, inicial: Dados | null = null) => {
    ui.aberta = args;
    ui.conversa = inicial;
    caixa.classList.add("caixa-aberta");
    painel.replaceChildren(conversaViva({
      ferramenta: "conversa_whatsapp",
      args,
      inicial,
      // A resposta de uma conversa já trocada não pode ficar guardada na linha da outra.
      aoMudar: (novo) => { if (ui.aberta === args) ui.conversa = novo; },
      acoes: acoesDaConversa,
      aoVoltar: () => {
        ui.aberta = ui.conversa = null;
        caixa.classList.remove("caixa-aberta");
        painel.replaceChildren();
        // O teclado volta para a linha de onde a pessoa saiu.
        const linha = [...listaEl.querySelectorAll<HTMLElement>(".linha")].findIndex((x) => x.getAttribute("aria-current") === "true");
        pintar();
        listaEl.querySelectorAll<HTMLElement>(".linha")[linha]?.focus();
      },
    }));
  };

  const pintar = () => {
    const aba = disponiveis.find((a) => a.chave === ui.aba) ?? disponiveis[0] ?? ABAS_WHATSAPP[0];
    abas.replaceChildren(...disponiveis.map((a) =>
      h("button", { type: "button", "aria-pressed": a === aba ? "true" : "false", class: `aba ${a === aba ? "ativo" : ""}`, onclick: () => { ui.aba = a.chave; pintar(); } },
        `${a.titulo} · ${texto(totais[a.chave])}`)));
    const itens = conversasDaAba(d, aba.chave);
    const total = num(totais[aba.chave]) ?? 0;
    const daVez = JSON.stringify(ui.aberta ?? null);
    const temMais = total > itens.length && v.args.por_estado !== POR_ESTADO_MAXIMO;
    const abrirLinha = (args: Dados) => {
      const rolagem = listaEl.querySelector(".linhas")?.scrollTop ?? 0;
      abrirConversa(args);
      pintar();
      const linhas = listaEl.querySelector(".linhas");
      if (linhas) linhas.scrollTop = rolagem;
      painel.querySelector<HTMLElement>(".conversa")?.focus({ preventScroll: true });
    };
    listaEl.replaceChildren(
      itens.length === 0
        ? vazio(d.busca ? "Nenhuma conversa com esse nome ou número." : aba.vazio)
        : h("ul", { class: "linhas", "aria-label": aba.titulo }, ...itens.map((c) => linhaConversa(c, JSON.stringify(argsDaConversa(c)) === daVez, abrirLinha))),
      ...(total > itens.length ? [h("div", { class: "acoes linhas-pe" }, h("span", { class: "item-meta" }, `Mostrando ${itens.length} de ${total}.`),
        temMais ? h("button", { type: "button", class: "link", onclick: () => void trocarConsulta(v, { ...v.args, por_estado: POR_ESTADO_MAXIMO }, { aba: aba.chave }) }, "Ver mais") : h("span", { class: "item-meta" }, "Use a busca para achar as outras."))] : []));
  };

  if (ui.aberta) abrirConversa(obj(ui.aberta), ui.conversa ? obj(ui.conversa) : null);
  pintar();
  return h("div", { class: "form" },
    Array.isArray(d.conversas) ? buscaConversas(d, v) : null,
    abas,
    d.aviso ? h("div", { class: "aviso aviso-atencao" }, texto(d.aviso)) : null,
    caixa,
    h("p", { class: "item-meta" }, `${PERIODOS_TEXTO[String(d.periodo)] ?? texto(d.periodo)}. Grupos ficam de fora.`),
  );
}

function situacaoChip(situacao: unknown): HTMLElement | null {
  return chip(rotulo(situacao), situacao === "nao_entregue" ? "chip-alerta" : situacao === "aberto" ? "chip-ok" : "");
}

function telaCaixaEmail(d: Dados): HTMLElement {
  const emails = lista<Dados>(d.emails);
  const direcao = d.direcao === "enviado" ? "enviado" : "recebido";
  const caixa = typeof d.caixa === "string" && d.caixa !== "todas" ? { caixa: d.caixa } : {};
  const abas = h("div", { class: "abas", role: "tablist", "aria-label": "Recebidos ou enviados" },
    ...(["recebido", "enviado"] as const).map((dir) =>
      h("button", { type: "button", role: "tab", "aria-selected": dir === direcao ? "true" : "false", class: `aba ${dir === direcao ? "ativo" : ""}`, onclick: () => { if (dir !== direcao) void abrir("caixa_email", { direcao: dir, ...caixa }); } },
        dir === "recebido" ? "Recebidos" : "Enviados")));
  const item = (e: Dados): HTMLElement => {
    const quem = typeof e.atleta === "string" ? `${texto(e.responsavel)} (família de ${e.atleta})` : texto(e.contato);
    const filhos: Filho[] = [
      h("div", { class: "item-topo" }, h("span", { class: "item-titulo" }, texto(e.assunto)), situacaoChip(e.situacao)),
      h("div", { class: "item-sub" }, `${direcao === "recebido" ? "De" : "Para"}: ${quem}`),
      e.previa ? h("p", { class: "texto-longo clamp", style: "margin:0" }, texto(e.previa)) : null,
      h("div", { class: "item-meta" }, `${dataHora(e.em)} · ${texto(e.caixa)}`),
    ];
    const args = typeof e.thread_id === "string" ? { thread_id: e.thread_id } : typeof e.lead_id === "string" ? { lead_id: e.lead_id } : null;
    return args ? itemClicavel(`Abrir e-mail ${texto(e.assunto)}`, () => void abrir("conversa_email", args), ...filhos) : h("li", { class: "item" }, ...filhos);
  };
  return h("div", { class: "form" },
    abas,
    h("p", { class: "subtitulo" }, `${texto(d.total)} e-mail(s) · caixa: ${texto(d.caixa)}`),
    emails.length === 0 ? vazio("Nenhum e-mail.") : h("ul", { class: "lista" }, ...emails.map(item)),
  );
}

function telaConversaEmail(d: Dados): HTMLElement {
  const emails = lista<Dados>(d.emails);
  const leadId = typeof d.lead_id === "string" ? d.lead_id : null;
  return h("div", { class: "form" },
    d.atleta ? h("p", { class: "subtitulo" }, `${texto(d.responsavel)} · família de ${texto(d.atleta)}`) : null,
    emails.length === 0 ? vazio("Nenhum e-mail encontrado.") :
      h("ul", { class: "lista" }, ...emails.map((e) => h("li", { class: "item" },
        h("div", { class: "item-topo" }, h("span", { class: "item-titulo" }, texto(e.assunto)), chip(rotulo(e.direcao), e.direcao === "recebido" ? "chip-info" : ""), situacaoChip(e.situacao)),
        h("div", { class: "item-meta" }, `${e.direcao === "recebido" ? "De" : "Para"} ${texto(e.contato)} · ${dataHora(e.em)}`),
        h("p", { class: "texto-longo", style: "margin:0" }, texto(e.texto))))),
    leadId ? h("div", { class: "acoes" },
      h("button", { type: "button", class: "primario", onclick: () => abrirCompositor({ id: leadId, athlete_name: d.atleta, guardian_name: d.responsavel, guardian_email: d.email_destino }, "email") }, "Responder por e-mail"),
      h("button", { type: "button", onclick: () => void abrir("dossie_lead", { id: leadId }) }, "Ficha")) : null,
  );
}

const ESCOPO_TEXTO: Record<string, string> = { desligado: "Desligado", lista: "Só a lista de teste", global: "Global" };

function telaFluxos(d: Dados): HTMLElement {
  if (d.fluxo) return telaFluxoDetalhe(d);
  const escopo = obj(d.escopo);
  const modo = String(escopo.modo ?? "desligado");
  const fluxos = lista<Dados>(d.fluxos);
  const naLista = modo === "lista" ? ` (${texto(escopo.contatos_na_lista)} contato(s) e ${texto(escopo.grupos_na_lista)} grupo(s) na lista)` : "";
  return h("div", { class: "form" },
    h("div", { class: `aviso aviso-${modo === "global" ? "ok" : modo === "lista" ? "atencao" : "info"}` },
      h("strong", null, `Envio dos fluxos: ${ESCOPO_TEXTO[modo] ?? modo}. `), `${texto(escopo.explicacao)}${naLista}`),
    fluxos.length === 0 ? vazio("Nenhum fluxo criado.") :
      h("ul", { class: "lista" }, ...fluxos.map((f) => itemClicavel(`Ver funil de ${texto(f.nome)}`, () => void abrir("fluxos_resumo", { fluxo_id: f.id }),
        h("div", { class: "item-topo" }, h("span", { class: "item-titulo" }, texto(f.nome)), chip(f.ligado ? "Ligado" : "Desligado", f.ligado ? "chip-ok" : "")),
        h("div", { class: "item-sub" }, `${texto(f.canal)} · ${texto(f.gatilho)}`),
        h("div", { class: "chips" },
          chip(`${texto(f.entradas_30d)} entradas`), chip(`${texto(f.capturas_30d)} capturas`), chip(`${texto(f.leads_30d)} leads`),
          chip(porcento(f.taxa_captura_pct) && `Captura ${porcento(f.taxa_captura_pct)}`, "chip-info"),
          f.canal_envia === false ? chip("Canal ainda não envia", "chip-morno") : null)))),
    h("p", { class: "item-meta" }, "Números dos últimos 30 dias. Só visualização: ligar, desligar ou editar um fluxo é no Engine."),
    abrirNoEngine("/fluxos"),
  );
}

function telaFluxoDetalhe(d: Dados): HTMLElement {
  const f = obj(d.fluxo);
  const blocos = lista<Dados>(d.funil_por_bloco);
  const taxa = (v: unknown) => (porcento(v) ? `taxa ${porcento(v)}` : "sem base");
  return h("div", { class: "form" },
    h("p", { class: "subtitulo" }, `${texto(f.nome)} · ${texto(f.canal)} · ${f.ligado ? "Ligado" : "Desligado"} · últimos ${texto(d.periodo_dias)} dias`),
    h("div", { class: "kpis" },
      kpi("Entradas", texto(d.entradas)),
      kpi("Capturas", texto(d.capturas), taxa(d.taxa_captura_pct)),
      kpi("Leads criados", texto(d.leads_criados)),
      kpi("Respostas", texto(d.respostas), taxa(d.taxa_resposta_pct)),
      kpi("Concluídas", texto(d.concluidas), taxa(d.taxa_conclusao_pct)),
      kpi("Abandonadas", texto(d.abandonadas))),
    blocos.length
      ? h("section", { class: "cartao" }, h("h2", null, "Funil por bloco (quantos chegaram)"), barras(blocos.map((b) => ({ rotulo: texto(b.bloco), valor: num(b.chegaram) ?? 0 }))))
      : vazio("Este fluxo ainda não tem blocos."),
    h("p", { class: "item-meta" }, "Só visualização: ligar, desligar ou editar é no Engine."),
    typeof f.id === "string" ? abrirNoEngine(`/fluxos/${encodeURIComponent(f.id)}`) : null,
  );
}

function telaCompositor(d: Dados, v: Visao): HTMLElement {
  const rascunho = obj(d.rascunho);
  let canal: "whatsapp" | "email" = d.canal === "email" ? "email" : "whatsapp";
  const leadId = String(d.lead_id ?? "");
  const atleta = texto(d.atleta);
  const responsavel = texto(d.responsavel);
  const inicial = typeof rascunho.mensagem === "string" ? limparRascunho(rascunho.mensagem) : "";
  const mensagem = h("textarea", { id: "msg-texto", maxlength: String(MENSAGEM_MAX), value: inicial });
  const assunto = h("input", { id: "msg-assunto", maxlength: "150", value: typeof rascunho.assunto === "string" ? rascunho.assunto : "" });
  const blocoAssunto = h("div", { class: "campo" }, h("label", { for: "msg-assunto" }, "Assunto"), assunto);
  const contador = h("div", { class: "contador", "aria-live": "polite" });
  const destino = h("p", { class: "subtitulo" });
  const links = h("div", { class: "aviso aviso-atencao quebra", hidden: true });
  const abas = h("div", { class: "acoes", role: "radiogroup", "aria-label": "Canal" });
  // Texto inteiro sempre à vista: sem rolagem interna escondendo um trecho no fim.
  const ajustarAltura = () => {
    mensagem.style.height = "auto";
    if (mensagem.scrollHeight > 0) mensagem.style.height = `${mensagem.scrollHeight + 2}px`;
  };
  const pintar = () => {
    blocoAssunto.hidden = canal !== "email";
    destino.textContent = `Para ${responsavel} (família de ${atleta}) · ${texto(canal === "whatsapp" ? d.whatsapp_destino : d.email_destino)}`;
    contador.textContent = `${mensagem.value.trim().length}/${MENSAGEM_MAX}`;
    const externos = linksExternos(mensagem.value);
    links.hidden = externos.length === 0;
    links.textContent = externos.length ? `Confira antes de enviar — link fora do site da Bolsa Atleta: ${externos.join(" · ")}` : "";
    abas.replaceChildren(
      h("button", { type: "button", role: "radio", "aria-checked": canal === "whatsapp" ? "true" : "false", class: canal === "whatsapp" ? "ativo" : "", onclick: () => { canal = "whatsapp"; pintar(); } }, "WhatsApp"),
      h("button", { type: "button", role: "radio", "aria-checked": canal === "email" ? "true" : "false", class: canal === "email" ? "ativo" : "", onclick: () => { canal = "email"; pintar(); } }, "E-mail"),
    );
    ajustarAltura();
  };
  mensagem.addEventListener("input", pintar);
  const inserirLink = h("button", {
    type: "button",
    onclick: () => {
      mensagem.value = `${mensagem.value.trimEnd()}\n\n${sessao?.link_agendamento ?? LINK_AGENDAMENTO_PADRAO}`;
      pintar();
      mensagem.focus();
    },
  }, "Inserir link de agendamento");
  pintar();
  requestAnimationFrame(ajustarAltura);
  const nomeCanal = () => (canal === "whatsapp" ? "WhatsApp" : "E-mail");
  return quadroPreparado(v, d, {
    faixa: "Confira o texto: nada é enviado até você clicar Enviar.",
    descrever: () => `${nomeCanal()} para ${responsavel} (família de ${atleta}): "${mensagem.value.trim()}"`,
    resumo: [],
    campos: [
      destino,
      abas,
      blocoAssunto,
      h("div", { class: "campo" }, h("label", { for: "msg-texto" }, "Mensagem"), mensagem, contador),
      links,
    ],
    extras: [inserirLink],
    depois: () =>
      v.ui?.canal === "whatsapp"
        ? h("button", { type: "button", onclick: () => void abrir("conversa_whatsapp", { lead_id: leadId }) }, "Ver se recebeu e respondeu")
        : null,
    botao: {
      rotulo: "Enviar",
      concluido: "Enviado ✓",
      classe: "primario",
      validar: () => {
        const n = mensagem.value.trim().length;
        if (n < MENSAGEM_MIN) return `Mensagem muito curta (mín. ${MENSAGEM_MIN}).`;
        if (canal === "email" && !assunto.value.trim()) return "Informe o assunto do e-mail.";
        return null;
      },
      executar: async (idem) => {
        v.ui = { canal };
        const enviada: EnvioRecente = { texto: mensagem.value.trim(), em: new Date().toISOString() };
        const r = await executarAcao("acao_enviar_mensagem", { lead_id: leadId, canal, mensagem: enviada.texto, assunto: canal === "email" ? assunto.value.trim() : undefined }, idem);
        if (r.ok && canal === "whatsapp") enviosDaTela.set(leadId, enviada);
        return r;
      },
      contar: () => `enviou ${canal === "whatsapp" ? "um WhatsApp" : "um e-mail"} para a família de ${citar(atleta)}: ${citar(mensagem.value.trim().slice(0, 300))}`,
    },
  });
}

/** Rascunho vindo do Claude: sem espaço sobrando nem bloco de linhas em branco escondendo o fim. */
function limparRascunho(t: string): string {
  return t.replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
}

/** Links que não são do site da Bolsa Atleta (o link de agendamento não alerta). */
function linksExternos(t: string): string[] {
  const achados = t.match(/https?:\/\/[^\s<>"']+/gi) ?? [];
  const proprio = (u: string) => {
    try {
      const host = new URL(u).hostname.toLowerCase();
      return host === "bolsaatletausa.com" || host.endsWith(".bolsaatletausa.com");
    } catch {
      return false;
    }
  };
  return [...new Set(achados.filter((u) => !proprio(u)))];
}

// ─── Quadros (compositor e preparar_*) ─────────────────────────────────

/** Sem `preparado_em` válido o quadro conta como vencido: falha fechada. */
function quadroExpirado(d: Dados): boolean {
  const em = typeof d.preparado_em === "string" ? Date.parse(d.preparado_em) : Number.NaN;
  return !Number.isFinite(em) || Date.now() - em > VALIDADE_QUADRO_MS;
}

const QUADRO_VENCIDO = "Este quadro passou de 30 minutos. Nada foi feito — peça ao Claude para preparar de novo.";

/** Chave da tentativa atual: `chave_quadro` com o último dígito hex = nº da tentativa. null = não dá para confirmar. */
function chaveDoQuadro(d: Dados, v: Visao): string | null {
  const base = typeof d.chave_quadro === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(d.chave_quadro) ? d.chave_quadro : null;
  const n = v.tentativa ?? 0;
  if (!base || n >= TENTATIVAS_QUADRO) return null;
  return `${base.slice(0, -1)}${n.toString(16)}`;
}

function travarCampos(campos: HTMLElement[], travado: boolean): void {
  for (const c of campos) {
    const alvos = c.matches("input, select, textarea, button") ? [c] : [...c.querySelectorAll<HTMLElement>("input, select, textarea, button")];
    for (const el of alvos) (el as HTMLInputElement).disabled = travado;
  }
}

interface OpcoesQuadro {
  /** Faixa do topo: quem propôs e que nada acontece antes do clique. */
  faixa?: string;
  /** Frase do que a ação faz, com os valores FINAIS (vai para o Claude e para o quadro fechado). */
  descrever: () => string;
  resumo: Filho[];
  campos?: HTMLElement[];
  /** Botões ao lado do principal que também travam durante a execução. */
  extras?: HTMLElement[];
  /** O próximo passo, mostrado só depois de concluir. */
  depois?: () => HTMLElement | null;
  botao: Omit<OpcoesBotao, "umClique" | "confirmar" | "aoConcluir" | "chave" | "aoIniciar" | "aoFalhar"> & {
    contar: (r: Resultado) => string;
  };
}

/** O quadro que o Claude abriu a partir do pedido no chat: o próprio quadro é a confirmação (1 clique). */
function quadroPreparado(v: Visao, d: Dados, o: OpcoesQuadro): HTMLElement {
  if (v.concluido) {
    return h("div", { class: "form" },
      v.concluido.resumo ? h("section", { class: "cartao" }, h("p", { class: "texto-longo", style: "margin:0" }, v.concluido.resumo)) : null,
      h("div", { class: `aviso aviso-${v.concluido.tipo}` }, v.concluido.mensagem),
      v.concluido.tipo === "info" ? null : o.depois?.());
  }
  const resumo = o.resumo.length ? h("section", { class: "cartao form" }, ...o.resumo) : null;
  if (quadroExpirado(d)) return h("div", { class: "form" }, resumo, h("div", { class: "aviso aviso-info" }, QUADRO_VENCIDO));
  const campos = o.campos ?? [];
  const extras = o.extras ?? [];
  const faixa = h("div", { class: "aviso aviso-info" }, o.faixa ?? "Proposto pelo Claude — confira antes de confirmar. Nada acontece até você clicar Confirmar.");
  const indisponivel = h("div", { class: "aviso aviso-atencao", hidden: true });
  const proximo = h("div", { class: "acoes" });
  let executando = false;
  const descartar = h("button", { type: "button", class: "link" }, "Descartar");
  descartar.addEventListener("click", () => {
    if (executando) return;
    const frase = o.descrever();
    v.concluido = { tipo: "info", mensagem: "Descartado — nada foi feito.", resumo: frase };
    aviso = null;
    quadrosVivos.delete(v);
    void contarAoClaude(`descartou a ação proposta (${citar(frase)}) — nada foi feito.`);
    desenhar();
  });
  const { contar, validar, ...base } = o.botao;
  const botao = botaoAcao({
    ...base,
    confirmar: base.rotulo,
    umClique: true,
    // Validade conferida no CLIQUE: quadro aberto há horas não executa.
    validar: () => (quadroExpirado(d) ? QUADRO_VENCIDO : (validar?.() ?? null)),
    chave: () => chaveDoQuadro(d, v),
    aoIniciar: () => {
      executando = true;
      descartar.hidden = true;
      travarCampos([...campos, ...extras], true);
    },
    aoFalhar: (r) => {
      executando = false;
      // Falha registrada no servidor: a próxima tentativa usa outra chave. Rede/em andamento: a mesma.
      if (!r.mesmaChave) v.tentativa = (v.tentativa ?? 0) + 1;
      descartar.hidden = false;
      travarCampos([...campos, ...extras], false);
    },
    aoConcluir: (r) => {
      executando = false;
      v.concluido = { tipo: r.atencao ? "atencao" : "ok", mensagem: r.mensagem, resumo: o.descrever() };
      faixa.hidden = true;
      indisponivel.hidden = true;
      const depois = o.depois?.();
      if (depois) proximo.replaceChildren(depois);
      void contarAoClaude(contar(r));
    },
  });
  // Chave de ações desligada / conexão sem ações: avisa já, em vez de só no clique (o clique confere de novo).
  void obterSessao().then((s) => {
    if (s.acoes_disponiveis || v.concluido || executando) return;
    indisponivel.textContent = `${s.motivo ?? "Ações indisponíveis nesta conexão."} Nada foi feito.`;
    indisponivel.hidden = false;
  });
  return h("div", { class: "form" },
    faixa,
    resumo,
    ...campos,
    indisponivel,
    h("div", { class: "acoes" }, ...extras, botao, descartar),
    proximo,
  );
}

const VERBO_DECISAO: Record<string, string> = { aprovar: "Aprovar", aprovar_sem_mensagem: "Aprovar sem mensagem", reprovar: "Reprovar" };

function telaPrepararDecisao(d: Dados, v: Visao): HTMLElement {
  const decisao = typeof d.decisao === "string" && d.decisao in VERBO_DECISAO ? d.decisao : "aprovar";
  const verbo = VERBO_DECISAO[decisao];
  const leadId = String(d.lead_id ?? "");
  const atleta = texto(d.atleta);
  const reprovar = decisao === "reprovar";
  const motivo = h("input", { id: "prep-motivo", maxlength: "500", placeholder: "Opcional", value: typeof d.motivo === "string" ? d.motivo : "" });
  return quadroPreparado(v, d, {
    descrever: () => `${verbo}: ${atleta}${reprovar && motivo.value.trim() ? ` (motivo: ${motivo.value.trim()})` : ""}`,
    resumo: [
      h("div", { class: "item-topo" }, h("span", { class: "item-titulo" }, `${verbo}: ${atleta}`), chipClasse(d.classe_ia), chip(num(d.score_financeiro) !== null ? `Score ${d.score_financeiro}` : null)),
      h("div", { class: "item-sub" }, `${texto(d.responsavel)} · ${texto(d.profissao)} · ${texto(d.faixa)}`),
      d.motivo_ia ? h("p", { class: "texto-longo clamp", style: "margin:0" }, texto(d.motivo_ia)) : null,
      h("div", { class: `aviso ${reprovar ? "aviso-atencao" : "aviso-info"}` }, texto(d.efeito)),
      h("button", { type: "button", class: "link", style: "align-self:flex-start", onclick: () => void abrir("dossie_lead", { id: leadId }) }, "Ver ficha completa"),
    ],
    campos: reprovar ? [h("div", { class: "campo" }, h("label", { for: "prep-motivo" }, "Motivo da reprovação"), motivo)] : [],
    botao: {
      rotulo: reprovar ? "Confirmar reprovação" : decisao === "aprovar" ? "Confirmar aprovação" : "Confirmar sem mensagem",
      concluido: reprovar ? "Reprovado ✓" : "Aprovado ✓",
      classe: reprovar ? "perigo-cheio" : "primario",
      executar: (idem) =>
        reprovar
          ? executarAcao("acao_reprovar_lead", { lead_id: leadId, motivo: motivo.value.trim() || undefined }, idem)
          : executarAcao("acao_aprovar_lead", { lead_id: leadId, sem_mensagem_automatica: decisao === "aprovar_sem_mensagem" }, idem),
      contar: (r) => `confirmou ${citar(verbo.toLowerCase())} para o lead ${citar(atleta)}. Resultado do Engine: ${citar(r.mensagem)}`,
    },
  });
}

function telaPrepararEtapa(d: Dados, v: Visao): HTMLElement {
  const dealId = String(d.deal_id ?? "");
  const atleta = texto(d.atleta);
  const etapas = lista<Etapa>(d.etapas);
  const nomeDe = (etapa: string) => etapas.find((e) => e.etapa === etapa)?.nome ?? etapa.replace(/_/g, " ");
  const opcoes = etapas.some((e) => e.etapa === d.nova_etapa) ? etapas : [...etapas, { etapa: String(d.nova_etapa), nome: texto(d.nome_nova_etapa) }];
  const sel = h("select", { id: "prep-etapa" }, ...opcoes.map((e) => h("option", { value: e.etapa, selected: e.etapa === d.nova_etapa }, e.nome)));
  const motivo = h("textarea", { id: "prep-motivo", rows: "2", maxlength: "500", style: "min-height:4rem", value: typeof d.motivo === "string" ? d.motivo : "" });
  // Sem pré-seleção: motivo da perda alimenta o relatório, a pessoa escolhe.
  const motivoPerda = h("select", { id: "prep-perda" },
    h("option", { value: "", selected: !d.motivo_perda }, "Escolha o motivo…"),
    ...lista<Dados>(d.motivos_perda).map((m) => h("option", { value: texto(m.valor), selected: m.valor === d.motivo_perda }, texto(m.nome))));
  const detalhe = h("input", { id: "prep-detalhe", maxlength: "500", placeholder: "O que aconteceu?", value: typeof d.detalhe_perda === "string" ? d.detalhe_perda : "" });
  const blocoPerda = h("div", { class: "form" },
    h("div", { class: "campo" }, h("label", { for: "prep-perda" }, "Motivo da perda"), motivoPerda),
    h("div", { class: "campo" }, h("label", { for: "prep-detalhe" }, "Detalhe da perda"), detalhe));
  const para = chip(texto(d.nome_nova_etapa), "chip-info") as HTMLElement;
  const volta = chip("Volta de etapa", "chip-alerta") as HTMLElement;
  const porEtapa = obj(d.retrocesso_por_etapa);
  const retrocesso = () => porEtapa[sel.value] === true || (d.retrocesso === true && sel.value === d.nova_etapa);
  const pintar = () => {
    blocoPerda.hidden = sel.value !== "perdido";
    para.textContent = nomeDe(sel.value);
    volta.hidden = !retrocesso();
    motivo.placeholder = retrocesso() ? "Obrigatório ao voltar etapa" : "Opcional";
  };
  sel.addEventListener("change", pintar);
  pintar();
  return quadroPreparado(v, d, {
    descrever: () => `${atleta}: ${texto(d.nome_etapa_atual)} → ${nomeDe(sel.value)}`,
    resumo: [
      h("div", { class: "item-titulo" }, atleta),
      h("div", { class: "chips" }, chip(texto(d.nome_etapa_atual)), h("span", { "aria-hidden": "true" }, "→"), h("span", { class: "sr" }, "para"), para, volta),
    ],
    campos: [
      h("div", { class: "campo" }, h("label", { for: "prep-etapa" }, "Nova etapa"), sel),
      h("div", { class: "campo" }, h("label", { for: "prep-motivo" }, "Motivo"), motivo),
      blocoPerda,
    ],
    botao: {
      rotulo: "Confirmar mudança de etapa",
      concluido: "Etapa alterada ✓",
      classe: "primario",
      validar: () =>
        sel.value === d.etapa_atual ? "O deal já está nessa etapa."
        : retrocesso() && !motivo.value.trim() ? "Voltar etapa pede um motivo."
        : sel.value === "perdido" && !motivoPerda.value ? "Escolha o motivo da perda."
        : sel.value === "perdido" && detalhe.value.trim().length < 3 ? "Descreva o motivo da perda."
        : null,
      executar: (idem) =>
        executarAcao("acao_mover_deal", {
          deal_id: dealId,
          nova_etapa: sel.value,
          motivo: motivo.value.trim() || undefined,
          motivo_perda: sel.value === "perdido" ? motivoPerda.value : undefined,
          detalhe_perda: sel.value === "perdido" ? detalhe.value.trim() : undefined,
          // O "de → para" que a pessoa viu: se o deal andou nesse meio-tempo, o servidor recusa.
          etapa_esperada: typeof d.etapa_atual === "string" ? d.etapa_atual : undefined,
        }, idem),
      contar: () => `confirmou a mudança de etapa: ${citar(atleta)} foi para ${citar(nomeDe(sel.value))}.`,
    },
  });
}

/** ISO → valor do <input type="datetime-local"> no fuso de quem está vendo. */
function paraDataLocal(iso: unknown): string {
  const t = typeof iso === "string" ? Date.parse(iso) : Number.NaN;
  if (!Number.isFinite(t)) return "";
  const d = new Date(t);
  return new Date(t - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function telaPrepararTarefa(d: Dados, v: Visao): HTMLElement {
  const dealId = typeof d.deal_id === "string" ? d.deal_id : null;
  const titulo = h("input", { id: "prep-titulo", maxlength: "200", value: typeof d.titulo === "string" ? d.titulo : "" });
  const prazo = h("input", { id: "prep-prazo", type: "datetime-local", value: paraDataLocal(d.prazo) });
  const prioridade = h("select", { id: "prep-prioridade" },
    ...["critica", "alta", "media", "baixa"].map((p) => h("option", { value: p, selected: p === d.prioridade }, rotulo(p))));
  const descricao = h("textarea", { id: "prep-descricao", rows: "2", maxlength: "2000", placeholder: "Opcional", style: "min-height:4rem", value: typeof d.descricao === "string" ? d.descricao : "" });
  const vinculo = d.atleta ? `Ligada a ${texto(d.atleta)}${d.sem_deal === true ? " (ainda sem deal no pipeline: a tarefa fica sem vínculo)" : ""}` : "Sem vínculo com lead";
  const prazoIso = () => {
    const t = Date.parse(prazo.value);
    return Number.isFinite(t) ? new Date(t).toISOString() : null;
  };
  return quadroPreparado(v, d, {
    descrever: () => `Tarefa "${titulo.value.trim()}" · prazo ${dataHora(prazoIso())} · prioridade ${rotulo(prioridade.value)}`,
    resumo: [
      h("div", { class: "item-titulo" }, "Nova tarefa para você"),
      h("div", { class: "item-sub" }, vinculo),
    ],
    campos: [
      h("div", { class: "campo" }, h("label", { for: "prep-titulo" }, "Tarefa"), titulo),
      h("div", { class: "duas-colunas" },
        h("div", { class: "campo" }, h("label", { for: "prep-prazo" }, "Prazo"), prazo),
        h("div", { class: "campo" }, h("label", { for: "prep-prioridade" }, "Prioridade"), prioridade)),
      h("div", { class: "campo" }, h("label", { for: "prep-descricao" }, "Descrição"), descricao),
    ],
    botao: {
      rotulo: "Confirmar tarefa",
      concluido: "Tarefa criada ✓",
      classe: "primario",
      validar: () => (titulo.value.trim().length < 3 ? "Dê um título à tarefa." : !prazoIso() ? "Informe o prazo." : null),
      executar: (idem) =>
        executarAcao("acao_criar_tarefa", {
          titulo: titulo.value.trim(),
          prazo: prazoIso(),
          prioridade: prioridade.value,
          descricao: descricao.value.trim() || undefined,
          deal_id: dealId ?? undefined,
        }, idem),
      contar: () => `confirmou e criou a tarefa ${citar(titulo.value.trim())}.`,
    },
  });
}

const TELAS: Record<string, (d: Dados, v: Visao) => HTMLElement> = {
  buscar_leads: telaBusca,
  dossie_lead: telaLead,
  fila_aprovacao: telaFila,
  resumo_pipeline: telaResumoPipeline,
  funil_periodo: telaFunil,
  listar_deals: telaPipeline,
  painel_executivo: telaPainel,
  conversa_whatsapp: telaConversa,
  enviar_whatsapp: telaEnvio,
  agenda_reunioes: telaAgenda,
  tarefas_abertas: telaTarefas,
  cobranca_parcelas: telaCobranca,
  marketing_cac: telaCac,
  saude_sistema: telaSaude,
  caixa_whatsapp: telaCaixaWhatsapp,
  caixa_email: telaCaixaEmail,
  conversa_email: telaConversaEmail,
  fluxos_resumo: telaFluxos,
  compor_mensagem: telaCompositor,
  preparar_decisao_lead: telaPrepararDecisao,
  preparar_mudanca_etapa: telaPrepararEtapa,
  preparar_tarefa: telaPrepararTarefa,
};

// ─── Desenho ────────────────────────────────────────────────────────────

function corpoDa(visao: Visao): HTMLElement {
  if (visao.resultado.isError) return h("div", { class: "aviso aviso-erro", role: "alert" }, textoDe(visao.resultado) || "Erro ao consultar o Engine.");
  const dados = dadosDe(visao.resultado);
  const tela = TELAS[visao.ferramenta];
  if (!dados || !tela) return h("pre", { class: "texto-longo" }, textoDe(visao.resultado));
  if (!QUADROS.has(visao.ferramenta)) return tela(dados, visao);
  // Quadro: o mesmo DOM volta a cada redesenho (sessão chegando, voltar da ficha) —
  // nada de um 2º "Confirmar" vivo enquanto o 1º clique ainda executa.
  const vivo = quadrosVivos.get(visao);
  if (vivo) return vivo;
  const el = tela(dados, visao);
  if (!visao.concluido) quadrosVivos.set(visao, el);
  return el;
}

function desenhar(): void {
  const visao = pilha[pilha.length - 1];
  const status = h("div", { id: "status", "aria-live": "polite" }, aviso ? h("div", { class: `aviso aviso-${aviso.tipo}` }, aviso.texto) : null);
  const topo = h("header", { class: "topo" },
    pilha.length > 1 ? h("button", { type: "button", class: "voltar", onclick: voltar, "aria-label": "Voltar" }, "←") : null,
    h("div", { style: "flex:1;min-width:0" }, h("div", { class: "marca" }, "Easy Control"), h("h1", null, visao ? (TITULOS[visao.ferramenta] ?? visao.ferramenta) : "Easy Control")),
  );
  const corpo = h("main", { id: "corpo" }, visao ? corpoDa(visao) : h("p", { class: "carregando", role: "status" }, "Carregando…"));
  raiz.replaceChildren(topo, status, corpo);
}

function aplicarContexto(ctx: McpUiHostContext | undefined): void {
  if (!ctx) return;
  if (ctx.theme) aplicarTema(ctx.theme);
  if (ctx.styles?.variables) aplicarVariaveis(ctx.styles.variables);
  if (ctx.styles?.css?.fonts) aplicarFontes(ctx.styles.css.fonts);
}

app.ontoolinput = (p) => {
  argsIniciais = obj(p.arguments);
};
app.ontoolresult = (r) => {
  const visao: Visao = { ferramenta: ferramentaDe(r), args: argsIniciais, resultado: r };
  if (pilha.length === 0) pilha.push(visao);
  else pilha[0] = visao;
  desenhar();
  // O conector de envio não tem sessão de ações: a tela dele só acompanha a conversa.
  if (visao.ferramenta === "enviar_whatsapp") return;
  // Carrega rótulos de etapa e o token cedo: nada de botão "morto" na 1ª ação.
  void obterSessao().then(() => desenhar());
};
app.onhostcontextchanged = (ctx) => aplicarContexto(ctx);

desenhar();
void app.connect().then(() => aplicarContexto(app.getHostContext()));
