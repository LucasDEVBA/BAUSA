# CLAUDE.md — BAUSA Engine

> Contexto do projeto para Claude Code. Complementa o CLAUDE.md global (~/.claude/CLAUDE.md).
> Regras do CLAUDE.md global continuam valendo — este arquivo só sobrescreve/acrescenta o que é específico deste projeto.
> Para regras de negócio detalhadas, ver `docs/regras-de-negocio.md`. Para mapa de módulos, ver `docs/modulos.md`.
> **Design System v2 (2026-07, redesign do zero):** LIGHT-first, identidade OFICIAL do brandbook BAU 2025 (`docs/DESIGN_SPEC.md` = contrato). Tokens em `src/app/globals.css` vencem em conflito. Primitivos reusáveis em `src/components/ui/` (Card, Button, Badge, DeltaBadge, StatCard, ChannelAction, InsightCard, PageHeader, ChartCard/ChartTooltip/PeriodSelector, BrandTabs, ScrollList). Docs antigos em `docs/design-system/` (Apple-grade) estão SUPERADOS.

---

## Identidade do Produto

**BAUSA Engine** é o sistema interno de gestão da Bolsa Atleta USA.
Centraliza pipeline comercial, acompanhamento de famílias, execução financeira e inteligência de matching atleta × escola.

- **Repositório:** https://github.com/LucasDEVBA/BAUSA
- **CEO/usuário principal:** Leandro Ribeiro

---

## Desvios do CLAUDE.md Global

| Regra global | Este projeto |
|---|---|
| `pnpm` como package manager | **`pnpm`** com path absoluto: `/Users/lucasbau/Library/pnpm/pnpm` |
| TypeScript `strict: true` | **`strict: true` ATIVO** — manter assim |
| Sem `any` | Válido — especialmente em tipos Recharts (`PieLabelRenderProps`) usar type guards numéricos |

---

## Stack

```
Next.js 16.1.6 (App Router)   React 19   TypeScript 5 (strict)
Tailwind CSS v4 (CSS-first: @import "tailwindcss")
Recharts 3 — gráficos (BarChart, LineChart, PieChart, FunnelChart)
Lucide React — ícones
Radix UI — primitivos (Dialog, Tabs, Select, Tooltip, Switch…)
React Hook Form + Zod — formulários
TanStack Query — server state
TanStack Table — tabelas
TanStack Virtual — virtualização de listas
Framer Motion — animações
Zustand — estado global
Supabase JS — BaaS (ainda não integrado — dados são mock)
date-fns — datas
sonner — toasts
```

---

## Paleta e Design System (v2 — light-first)

> **Design System v2** (2026-07, reconstrução do zero). Tokens em `src/app/globals.css` (CSS-first, Tailwind v4).
> Contrato = `docs/DESIGN_SPEC.md`. **Regra: zero hex solto — sempre tokens.**

- **Tema LIGHT é o padrão** (toggle no Header; classe `.dark` opcional no `<html>`; persiste em
  `localStorage` `bausa-theme`; anti-FOUC adiciona `.dark` só se escolhido).
- **Paleta OFICIAL do brandbook BAU 2025:**
  - Marca: `bau-blue` (#193b8b, = `primary`) · `bau-blue-2` (#476bc0) · `bau-burgundy` (#8e1824,
    acento) · `bau-burgundy-2` (#c04753). **Sem dourado** (fora da marca oficial — `bau-gold`
    permanece só como token legado, evitar uso).
  - Superfícies: fundo off-white `bg-background` · `bg-card` (branco) · `bg-popover` · `bg-secondary`.
  - Texto: `text-foreground` (tinta azul-escura) · `text-muted-foreground` · `text-label-tertiary`.
  - Status (tinted fill): `sys-green/orange/red/blue/purple`, lead `lead-hot/warm/cold`.
  - Charts (convenção de série): `chart-1`=azul, `2`=bordô, `3`=roxo, `4`=laranja, `5`=teal.
- **Primitivos** (`src/components/ui/`, import via `@/components/ui`): `Card`, `Button`, `Badge`,
  `DeltaBadge`, `Input`, `Skeleton`, `EmptyState`, `PageHeader`, `StatCard` (KPI eyebrow+delta),
  `ChannelAction` (WhatsApp verde/E-mail azul), `InsightCard` (Gemini), `ChartCard`/`ChartTooltip`/
  `PeriodSelector`, `BrandTabs`, `ScrollList` (lista rolável em card de altura fixa — ver abaixo).
  **Reusar sempre; não criar markup ad-hoc.**
- **Listas em card com altura fixa** (`ScrollList`): quando um card de dashboard/painel contém uma
  lista que pode crescer, o card deve ter **altura fixa** e a lista **rolar por dentro**. Padrão:
  card `flex flex-col h-[Nrem]`, cabeçalho `shrink-0`, e o wrapper da lista vira
  `<ScrollList className="space-y-*">` (já é `min-h-0 flex-1 overflow-y-auto` + scrollbar fino
  `.crm-scroll` + calha; use `gutter={false}` em listas edge-to-edge com `divide-y`). Cards irmãos
  no mesmo grid usam a **mesma** altura. NÃO aplicar em tabela/lista primária de página inteira
  (que já rola no nível do `<main>`).
- **Liquid glass**: `.liquid-glass` (sidebar/header/modais/sheets/tooltips escuros). Gradiente de
  marca (`bg-gradient-brand`, azul→bordô) em avatar/hero — nunca atrás de texto.
- **A11y**: `:focus-visible` global (anel `--ring` = azul BAU), `prefers-reduced-motion`/`-transparency`.
  **Charts: nunca usar `--chart-grid` como cor de texto** (é linha; use `--muted-foreground`).

> Exceção de cor real (não-tema): budgets de **escola** em USD (`min/strong_budget_usd`).

---

## Atualizações recentes

### Observabilidade total + Plataforma de Agents (2026-07-20, PRs #279–#287)
- **`/observabilidade`** (CEO; abas como sub-rotas — padrão /minha-area): **Monitor de filas**
  (motor `src/lib/observabilidade-checks.ts`: conexão Z-API real, fila interna, envios sem
  espelho por correlação marca×`whatsapp_mensagens` tail-10, timing entre etapas, filas presas
  c/ invariantes classe+timing; + visual herdado do monitor antigo), **Geral** (funil 24h
  envios×espelhadas, pings de CFs c/ secret inválido, Supabase, Gemini, 13+ checks de fluxo) e
  **Saúde das automações** (`src/lib/observabilidade-automacoes.ts` — TODA automação nasce
  vigiada: erro crônico/runs presos/silêncio; heurística de mediana SÓ na tela, NUNCA no alerta
  automático; campo opcional "SLA de silêncio" no builder → `gatilho_config.sla_horas`;
  deep-link `/automacoes?tab=execucoes&automacao=<id>`). `/automacoes-monitor` → redirect.
  ⚠️ `form_submissions` NÃO tem `created_at` (é `submitted_at`); PostgREST devolve erro sem
  lançar — SEMPRE checar `res.error`.
- **Plataforma de Agents** (`/agents` → seção "Seus agents"): tabela `agents` (capacidades
  `conversa|automacao|analise|chatbot_autonomo`), `src/lib/actions/agents.ts` (CRUD CEO-only;
  `listarAgentsAtivos(capacidade)` devolve SÓ id/nome/descricao — prompt nunca vai ao client),
  `agents-analise.ts` (análise sob demanda, CEO, usa padrão [phone, lid]). Integrações com
  fallback garantido: copiloto selecionável (`agentId` em `sugerirRespostaChatbot`), `agent_id`
  em `ia_prompt`/`ia_condicao` (inline continua obrigatório), agent por conversa no chatbot
  autônomo (persona SÓ — `criterio` global literal). Guard `tests/agents-invariants.test.js`.

### CAC — ROI exato por campanha + Insights de IA (2026-07)
- **`/analytics/cac`** ganhou a seção **ROI exato por campanha**: gasto do Meta
  (`meta_ads_campanha.campanha_id`) cruzado 1:1 com as conversões via
  `form_submissions.utm_id` (contrato→deal→atleta→form_submission), série diária
  de gasto, estado vazio de ativação. Query `fetchCampanhaMetrics` em
  `src/lib/cac-queries.ts`. Distinto do "ROI por canal" (aproximado).
- **Insights de IA** (Gemini, sob demanda, só CEO): `src/lib/gemini.ts` (client
  server-side, gemini-2.5-flash, JSON mode, erros tipados) + server action
  `gerarInsightsCac` em `src/lib/actions/cac-insights.ts` (Zod, sanitização do
  nome de campanha, degradação graciosa). **Requer `GEMINI_API_KEY` no ambiente
  do CRM (Vercel)** — sem ela a UI mostra "IA não configurada" sem quebrar.

### Redesign do zero — v2 (2026-07)
- **Design System reconstruído do zero**, LIGHT-first, na **paleta oficial do brandbook** (azul
  `#193b8b`, bordô `#8e1824`, off-white; **sem dourado**). `globals.css` reescrito; nomes de token
  preservados como contrato. Contrato/plano: `docs/DESIGN_SPEC.md`.
- **Primitivos novos** em `src/components/ui/` (ver seção Paleta). **Shell** (Sidebar/Header),
  **Leads** (KPI strip), **Pipeline** (board premium), **War Room** (charts a11y) recompostos.
- **Integridade (§8):** removida toda UI falsa — busca "⌘K" inerte, indicadores "Ao vivo"
  (realtime inexistente), badge "8" hardcoded.
- **Rotas:** `/dashboard` removido (consolidado em `/leads`). A tela de detalhe de lead/deal
  ("Visão Executiva", sub-nav seccionada) é o **norte do design** — preservada.
- Sequência: redesign2 F0–F6 (PRs #138–144). Famílias (`/familias-crm` · `/familias-pipeline` ·
  `/familias`) **já é unificada** via `FamiliasNav` (abas Experiência/Jornada/Lista) — não requer
  consolidação. Telas restantes (Escolas/Financeiro/etc.) já renderizam no v2 com header ad-hoc.

### Design System Apple-grade (2026-06) — SUPERADO pelo v2 acima
- **Design System Apple-grade** no CRM inteiro + **tema claro/escuro** (toggle no Header) + **liquid glass**.
- **Logo BAU** no sidebar; **sidebar recolhível** (persiste em `localStorage`).
- **Meu Perfil** (`/perfil`): editar nome, **trocar senha** (Supabase Auth), **foto de perfil**
  (Storage bucket `avatars`, público). Abre pelo nome no footer do sidebar; **avatar no sidebar e header**.
- **Gestão de usuários** (Configurações → aba **Usuários**): listar, editar **papel/ativo**, e **criar usuário**
  (nível CEO; admin API do Supabase Auth — requer `SUPABASE_SERVICE_KEY` no ambiente; sem ela, o resto funciona).
- **Papel `cto`** (novo, migration `20260619034922_papel_cto.sql`): permissões **IDÊNTICAS ao CEO**, distinto só
  na exibição. A equivalência é resolvida em **um único ponto** de autorização: `getUserPapel()` (app) e
  `public.get_user_papel()` (RLS) mapeiam **cto→ceo** — por isso nenhuma policy/gate `= 'ceo'` precisou mudar.
  O papel REAL de exibição vem de `getUserProfile().papel`. Helpers em `src/lib/papel.ts` (`isCeoLevel`, `PAPEL_LABEL`).
- **Rename** de campos: métricas de receita (War Room/analytics) `*_usd` → `*_brl` (valores sempre BRL).
  Budgets de **escola** seguem `*_usd` (orçamento real em USD). War Room agora exibe **R$**.

> Arquivos-chave: `src/lib/papel.ts` (helpers de papel), `src/lib/actions/usuarios.ts` (server actions),
> `src/lib/supabase-admin.ts` (client service-role, **server-only**), `src/lib/avatar-upload.ts`,
> `src/app/(dashboard)/perfil/`, `src/components/configuracoes/UsuariosTab.tsx`,
> `supabase/migrations/20260610000000_avatars_bucket.sql`, `supabase/migrations/20260619034922_papel_cto.sql`.

---

## Moeda

**Todos os valores monetários são em BRL (R$).** Não usar USD em novos campos.

- Campos de deal: `deal_value_brl`, `signal_value_brl`, `remaining_value_brl`
- Campos de família: `contract_value_brl`
- Campos de financeiro: `mrr_brl`, `total_received_brl`, etc.
- Exceção: `School` usa `min_budget_usd` / `strong_budget_usd` (orçamento da família em USD para fins de matching com escolas americanas)
- **Campo de dinheiro com centavos = `MoneyInput`** (`@/components/ui`, 2026-10, T6): texto `inputMode="decimal"`, parse pt-BR (`7800`/`7.800` → 7800; `7.800,50`), formata `7.800,00` ao sair do campo, sem reformatar enquanto digita; valor 0 começa vazio ao focar (com "0,00" no campo a digitação colava no fim e virava inválida). **Nunca** `type="number"` para dinheiro (lia "7.800" como 7,8 — contrato da Amanda). `CurrencyInput` (reais inteiros) segue só em Parâmetros.
- Formatação/soma de dinheiro: `formatarMoeda`, `parseValorBRL`, `paraCentavos`/`deCentavos` de `@/lib/financeiro/calculo.mjs` (somar sempre em centavos).

---

## Integração Supabase (Dados Reais)

Este projeto está **totalmente integrado** com o Supabase do BAUSA. Não usa mais dados mock.

**Credenciais:** `.env.local` com `NEXT_PUBLIC_SUPABASE_URL` e `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`

### Arquivos de infraestrutura
| Arquivo | Propósito |
|---------|-----------|
| `src/lib/supabase-browser.ts` | Client Supabase para browser (client components) |
| `src/lib/supabase-server.ts` | Client Supabase para server components (com cookies) |
| `src/lib/supabase-audit.ts` | Client com audit trail (chama `set_audit_user` RPC) |
| `src/lib/auth.ts` | Auth: getSession, getUserProfile, requirePapel |
| `src/middleware.ts` | Middleware: protege rotas, redireciona para /login |

### Server Actions (src/lib/actions/)
| Arquivo | Funções |
|---------|---------|
| `leads.ts` | promoverLead (manual, legado) |
| `deals.ts` | moverDeal, atualizarDeal |
| `financeiro.ts` | updateNfData, solicitarCancelamento, excluirContratoSemPagamento (wrapper de `fin_descartar_contrato`) |
| `financeiro-contrato.ts` | **Toda escrita de contrato/parcela** via RPC `fin_*` (2026-10): carregarContrato(DoDeal), criarContratoCompleto, registrarSinal, salvarCondicoesContrato (escolher plano/editar), baixarParcela, estornarParcela, editarParcela, quitarContrato, lancar/removerCustoAluno, listar/salvarCatalogoServicos. Resultado `AcaoResult { success, code, error, avisos, gamificacao }` |
| `contratos.ts` | getContratos (carteira; situação pela MESMA regra `estadoContrato` do contrato), getContratoDetalhe |
| `experiencia.ts` | registrarContato, atualizarExperiencia, escalonarCEO |
| `escolas.ts` | criarEscola, atualizarEscola, sugerirEscolas, calcularMatch |
| `automacoes.ts` | criarTarefa, marcarTarefaConcluida, getNotificacoesNaoLidas |
| `whatsapp.ts` | enviarWhatsAppManual, enviarConviteReuniao |
| `calendario.ts` | registrarLinkCalendario |
| `configuracoes.ts` | getConfiguracoes, atualizarConfiguracao |
| `faq.ts` | listarArtigos, salvarArtigo, registrarAcesso |
| `indicacoes.ts` | marcarRecompensaEntregue |
| `documentos.ts` | listarDocumentos, adicionarDocumento, atualizarStatusDocumento |

### Automações
| Arquivo | Propósito |
|---------|-----------|
| `src/lib/automacoes/verificar-alertas.ts` | Detecta 5 tipos de alerta no pipeline |
| `src/lib/war-room-queries.ts` | Queries centralizadas para War Room |

---

## Fluxo Lead → Aprovação → Pipeline (gate humano desde 2026-08-10)

1. Lead preenche formulário → `form_submissions` (BAUSA)
2. Cloud Function `qualify-lead` classifica via Gemini (pré-qualificação)
3. Se QUENTE/MORNO → `aprovacao_status='pendente'` — **fila de aprovação**
   (botão no War Room + banner em /leads → modal lista+preview com Instagram,
   recomendação da IA e todos os dados). FRIO é descartado como sempre.
4. CEO/CTO **aprova** (`aprovarLead` — CAS + cria `atleta` + `deal` com ramo de
   timing) ou **reprova** (`reprovarLead` — sem pipeline, sem mensagens).
   Componente: `src/components/leads/AprovacoesLeads.tsx`; actions em
   `src/lib/actions/leads.ts`. Deep-link: `/leads?aprovacao=pendente`.
5. Só lead APROVADO entra nos schedulers (WhatsApp 22h, timing alt, retomada) —
   invariante `aprovacao_status=eq.aprovado` (guard de CI + paridade nos
   monitores de fila). Toggle `aprovacao_manual` em /automacoes (desligado =
   fluxo antigo 100% automático).
6. `calendar-webhook` detecta reunião → move deal para `reuniao_marcada`
7. CEO gerencia no Pipeline Kanban (este projeto)

**Separação de conceitos:**
- **Qualificado Gemini** (`qualificado_gemini`): fixo, classificação IA na entrada
- **Lead Score** (`lead_score` 0-100): dinâmico, melhora conforme dados preenchidos
- **Classificação Score** (hot/warm/cold): derivada do lead_score pelo trigger SQL

---

## Páginas e Rotas

| Rota | Acesso | Dados Supabase |
|------|--------|----------------|
| `/login` | Público | Supabase Auth |
| `/war-room` | CEO | deals, contratos, parcelas, crm_experiencia, configuracoes |
| `/war-room/dashboard` | CEO | Todas as métricas consolidadas |
| `/war-room/meta` | CEO | Receita vs meta mensal |
| `/war-room/funil` | CEO | Deals por etapa |
| `/war-room/caixa` | CEO | Parcelas recebidas/previstas |
| `/war-room/risco` | CEO | Parcelas atrasadas, deals sem ação |
| `/war-room/posicionamento` | CEO | Mix de planos (Legacy/Journey/Start) |
| `/war-room/familias` | CEO | crm_experiencia (temperatura, status) |
| `/leads` | CEO | form_submissions + atletas — KPI strip (Total/Quente/Morno/Frio) + tabela. **`/dashboard` foi removido/consolidado aqui (redesign2 F2)** |
| `/pipeline` | CEO | deals + atletas + form_submissions (Kanban drag-drop) |
| `/financeiro` | CEO | contratos_financeiros + parcelas |
| `/escolas` | CEO | escolas |
| `/matching` | CEO | atletas + escolas + estrategia_escolas |
| `/familias-crm` | CEO + Head | crm_experiencia + atletas + deals |
| `/analytics` | CEO | parcelas + contratos (receita 24 meses) |
| `/configuracoes` | CEO | Configurações (8 abas) + aba **Usuários** (listar/editar papel·ativo / criar usuário) |
| `/sistema` | CEO + Head | **Hub Sistema**: grid de módulos (Tarefas/Documentos/FAQ/Indicações p/ todos; Automações/Monitor/Audit/Config só CEO); item único no sidebar com sub-itens |
| `/automacoes` | CEO | **Builder de automações** (gatilho→condições→ações; nasce pausada) + aba **Execuções** (KPIs 7d, runs com status/tentativas/resultado, Reprocessar). Engine: CF `automation-engine` (1x/h min 30). Tabelas `automacoes`/`automacao_runs`; actions em `src/lib/actions/automacoes-builder.ts`; types `src/types/automacao.ts` |
| `/observabilidade` (+`/geral`, `/automacoes`) | CEO | **Cobertura total de monitoramento** — 3 abas como sub-rotas: Monitor de filas, Observabilidade geral, Saúde das automações. Motores em `src/lib/observabilidade-checks.ts` e `observabilidade-automacoes.ts`. Botão "Verificar agora" (force-dynamic + router.refresh) |
| `/agents` | CEO | Hub de agents de IA: famílias nativas (copilotos, autônomo, sistema, memória, automação) + **"Seus agents"** (CRUD da tabela `agents` com 4 capacidades) |
| `/ads` (+`/desempenho`, `/roi`, `/campanha/[id]`) | CEO | **Meta Ads Manager** (épico A1/A1.5/A2): Campanhas (cards c/ criativo 512px, filtros status/busca, ativas primeiro, clique→detalhe), Desempenho (presets 7d–12m + range custom via querystring, 7 gráficos), CAC/ROI (tabela por campanha, motor do cac-queries), detalhe (hero, KPIs vida, ROI 12m, conjuntos, anúncios, leads da campanha). **Escrita A2**: pausar/reativar + orçamento diário — CEO-only, confirmação explícita, audit_logs, token separado `META_ACCESS_TOKEN_MANAGE` (leitura usa `META_ACCESS_TOKEN`; envs em Vercel prod+preview). Libs `src/lib/meta-ads.ts` (leitura) e `meta-ads-escrita.ts`; actions `src/lib/actions/ads.ts`. Guard `tests/ads-escrita-invariants.test.js`. Gotcha: client Supabase criado na page e injetado (dentro de lib concorrente = fetch failed no dev) |
| `/fluxos` | CEO | **Fluxos** — o "ManyChat próprio". Builder de conversa: 11 gatilhos (comentário em post/Reels, novo seguidor, resposta/menção de Story, DM, palavra-chave no WhatsApp, link ref, manual, agendado) × 12 tipos de bloco (mensagem, pergunta, botões, condição, IA, delay, tag, **captura**, handoff, ação no CRM, fim). Métricas e funil por bloco derivados de `fluxo_eventos` (append-only) em `src/lib/fluxos-queries.ts`; sugestão/diagnóstico de fluxo por IA em `src/lib/actions/fluxos-ia.ts`. **Métrica-rei = captura** (conversa que virou contato no funil). Motor: CF `fluxo-engine`. ⚠️ **Duas travas de envio** — `fluxos.ativo` (nasce FALSE) **e** o gate `fluxos_escopo` (card na própria tela: Desligado/Só estes/Global, fail-closed). Canal Instagram fica visível mas **não envia** até o App Review — o aviso está em `CANAL_CATALOG` |
| `/api/mcp` + `/.well-known/oauth-protected-resource` | Bearer OAuth (CEO/CTO) | **Conector do Claude** (MCP remoto, Streamable HTTP sem sessão, SDK `@modelcontextprotocol/sdk`). Token = JWT do usuário emitido pelo servidor OAuth 2.1 do Supabase (`client_id` obrigatório) → consultas com RLS. Consultas SÓ leitura em `src/lib/mcp/{ferramentas,leituras-operacao,leituras-gestao,leituras-caixas,preparos}.ts`, ações só pela tela com clique humano (`acoes.ts`), lista oficial em `capacidades.ts`; automações/chatbot fora e Fluxos só visualização (guard teste 9); toda ferramenta que o Claude vê começa por `SO_QUANDO_CHAMADO` (só age com `/easy-…` ou citado pelo nome — teste 10); auth em `src/lib/mcp/auth.ts` (401 com `WWW-Authenticate: Bearer resource_metadata=…`, 403 para papel ≠ CEO/CTO). Público no middleware (a rota se protege) |
| `/api/mcp-envio` + `/.well-known/oauth-protected-resource/api/mcp-envio` | Bearer OAuth (CEO/CTO) | **Conector de ENVIO do Claude** (`/easy-whatsapp`, `/easy-email`): servidor à parte (`src/lib/mcp/envio.ts`) com 3 ferramentas para o modelo (`buscar_contato` mascarado, `enviar_whatsapp`, `enviar_email`), para lead OU qualquer número/e-mail informado, + `acompanhar_conversa`, que só a tela chama (abre depois do envio: recebeu? leu? respondeu? — `conversa.ts` + `situacao-mensagem.ts`, os mesmos da `conversa_whatsapp`). É a única superfície em que o **modelo** dispara a ação (`destructiveHint` → o Claude pede permissão); passa por `executarRegistrada` (`acoes.ts`): só cliente claude.ai, chave própria `conector_claude_envio`, 30/h (15/h fora do cadastro), anti-duplicata **por endereço** (`contato-envio.ts`: mesmo contato pelo nome, pelo número ou pelo quadro = mesmo envio) e trilha em `mcp_acoes`. Número ambíguo é recusado (`telefone.ts`). Falha não confirmada volta com "pode ter chegado", nunca com "tente de novo". Guard `tests/mcp-envio-invariants.test.js`; menu `/easy-*` (plugin) em `docs/claude-plugin/easy-control` |
| `/oauth/consent` | Autenticado; aprovar só CEO/CTO | Consentimento OAuth do conector: `getAuthorizationDetails` → Permitir/Recusar (`src/lib/actions/oauth-consentimento.ts`). Aprova só destino oficial do Claude (`src/lib/mcp/redirect-consentimento.ts`). Sem login, o middleware manda para `/login?next=…` e o login volta para cá (único `next` aceito) |
| `/perfil` | Autenticado (todos) | **Meu Perfil**: nome, **trocar senha** (Supabase Auth), **foto** (bucket `avatars`). Abre pelo nome no footer do sidebar |
| `/minha-area` | Head | Área do Head (dashboard) — **distinto** de `/perfil` |

**Pipeline DealDetailSheet (4 abas):**
- Resumo: Qualificação Gemini + Lead Score + info rápida + campos editáveis
- Reunião: Status, data, link, ações WhatsApp
- Dados: Campos do atleta (preencher melhora o Lead Score)
- Histórico: Timeline de eventos (WhatsApp, follow-ups, reunião, etapas)

---

## Estrutura de Arquivos

```
src/
├── app/
│   ├── page.tsx                       → redirect para /war-room
│   └── (dashboard)/
│       ├── layout.tsx                 → Sidebar + Header
│       ├── analytics/page.tsx         → Analytics com seletor de período
│       ├── dashboard/page.tsx         → KPIs de Leads
│       ├── escolas/page.tsx           → Banco de Escolas
│       ├── familias-crm/page.tsx      → CRM Experiência das Famílias (novo)
│       ├── families/page.tsx          → Módulo Famílias (legado, mantido)
│       ├── financeiro/page.tsx        → Módulo Financeiro
│       ├── leads/
│       │   ├── page.tsx               → Tabela de Leads
│       │   └── novo/page.tsx          → Formulário entrada de lead (6 etapas)
│       ├── matching/page.tsx          → Motor de Match atleta×escola
│       ├── pipeline/page.tsx          → Kanban 14 estágios
│       └── war-room/
│           ├── page.tsx               → Overview compacto 3×2 cards
│           ├── dashboard/page.tsx     → Dashboard completo (todas as seções)
│           ├── meta/page.tsx
│           ├── funil/page.tsx
│           ├── caixa/page.tsx
│           ├── risco/page.tsx
│           ├── posicionamento/page.tsx
│           └── familias/page.tsx
├── components/
│   ├── layout/
│   │   ├── Sidebar.tsx                → Navegação com sub-itens e activeRoutes
│   │   └── Header.tsx                 → Breadcrumb via BREADCRUMB_MAP
│   ├── dashboard/
│   │   ├── MetricCard.tsx             → Card KPI reutilizável (variant: hot/warm/cold/default/purple)
│   │   ├── ClassificationChart.tsx
│   │   ├── LeadsOverTimeChart.tsx
│   │   └── RecentLeads.tsx
│   ├── pipeline/
│   │   └── DealCard.tsx               → Card kanban com FinancialProgressBar e product_tier badge
│   ├── war-room/
│   │   ├── WarRoomSectionCard.tsx     → Card clicável do overview (variant, lines, badge)
│   │   ├── GoalProgressCard.tsx
│   │   ├── CommercialFunnelSection.tsx
│   │   ├── ConversionFunnel.tsx
│   │   ├── CashFlowSection.tsx
│   │   ├── RevenueBarChart.tsx
│   │   ├── RiskRevenueSection.tsx
│   │   ├── PositioningSection.tsx
│   │   ├── FamilyExperienceSection.tsx
│   │   ├── FamilyRiskDonut.tsx
│   │   ├── FamilyStageChart.tsx
│   │   └── AlertsPanel.tsx
│   └── ui/                            → shadcn/ui primitivos
├── lib/
│   ├── supabase-browser.ts            → Client Supabase (browser/client components)
│   ├── supabase-server.ts             → Client Supabase (server components)
│   ├── supabase-audit.ts              → Client com audit trail (set_audit_user RPC)
│   ├── auth.ts                        → Auth: getSession, getUserProfile, requirePapel
│   ├── war-room-queries.ts            → Queries centralizadas para War Room
│   ├── actions/                       → Server Actions (deals, leads, financeiro, etc.)
│   ├── automacoes/                    → Verificação de alertas automáticos
│   └── utils.ts                       → cn(), getInitials(), formatRelativeTime(), formatDate()
└── types/
    ├── deal.ts                        → DealStage (14), ProductTier, DealStageConfig, DEAL_STAGE_CONFIG
    ├── family.ts                      → Family, FamilyJourneyStage (6), FamilyStatus, FamilyTemperature + aliases legado
    ├── financial.ts                   → PlanType, PLAN_CONFIG, Contract, Receivable, FixedCost, VariableCost
    ├── lead.ts                        → Lead, LeadClassification, LeadStatus
    ├── matching.ts                    → SchoolMatch, MatchClassification, MATCH_CLASSIFICATION_CONFIG
    ├── revenue.ts                     → MetaRevenueMetrics, CommercialFunnelMetrics, WarRoomMetrics…
    └── school.ts                      → School (valores crus do banco), HistoricoEscola, ContatoEscola — enums/rótulos em components/escolas/school-options.ts
```

---

## Roteamento e Navegação

### Rotas principais

| Rota | Descrição |
|---|---|
| `/` | Redirect → `/war-room` |
| `/war-room` | Overview compacto (6 cards 3×2) |
| `/war-room/dashboard` | Todas as seções em uma tela (scroll) |
| `/war-room/meta` | Seção detalhada Meta e Receita |
| `/war-room/funil` | Funil Comercial detalhado |
| `/war-room/caixa` | Caixa detalhado |
| `/war-room/risco` | Receita em Risco + Alertas |
| `/war-room/posicionamento` | Posicionamento por produto |
| `/war-room/familias` | Experiência das Famílias |
| `/analytics` | Analytics com período + comparação |
| `/dashboard` | KPIs de Leads |
| `/leads` | KPI strip + tabela de leads qualificados (`/dashboard` consolidado aqui) |
| `/leads/novo` | Formulário de entrada de lead (6 etapas) |
| `/pipeline` | Kanban 14 estágios |
| `/families` | Módulo famílias (legado) |
| `/familias-crm` | CRM Experiência das Famílias (novo) |
| `/escolas` | Banco de Escolas |
| `/matching` | Motor de Match |
| `/financeiro` | Módulo Financeiro |

### Sidebar — grupos de navegação

`NAV_GROUPS`: **EXECUTIVO → COMERCIAL → INTELIGÊNCIA → FAMÍLIAS → SISTEMA**

- Sub-itens aparecem quando `isParentActive = true` (rota filha ativa)
- `activeRoutes?: string[]` no `NavItem` — ativa o pai em rotas que não são sub-paths
- Breadcrumbs em `Header.tsx` via `BREADCRUMB_MAP` — adicionar nova rota aqui ao criar página

---

## Pipeline — 14 Estágios

```typescript
type DealStage =
  | "lead"                  // 0 — entrada
  | "reuniao_marcada"       // 1 — agendamento confirmado
  | "reuniao_realizada"     // 2 — reunião ocorreu
  | "diagnostico_fit"       // 3 — diagnóstico e fit confirmado
  | "alinhamento_estrategico" // 4 — alinhamento do projeto
  | "proposta_enviada"      // 5 — proposta comercial enviada
  | "followup_proposta"     // 6 — follow-up ativo
  | "negociacao"            // 7 — negociação em curso
  | "contrato_enviado"      // 8 — contrato enviado para assinatura
  | "contrato_assinado"     // 9 — FINANCEIRO: contrato assinado ✓
  | "sinal_pago"            // 10 — FINANCEIRO: sinal recebido
  | "admission_process"     // 11 — FINANCEIRO: processo de admissão
  | "concluido"             // 12 — FINANCEIRO: concluído ✓
  | "perdido";              // 13 — perdido (isLost: true)

type ProductTier = "Legacy" | "Journey" | "Start";
```

- Estágios com `isFinancial: true` (9–12) renderizam `FinancialProgressBar` no `DealCard`
- `DealStageConfig.isLost` controla estilo diferenciado do estágio "perdido"
- Todo deal ativo deve ter `next_action` + `next_action_date` preenchidos

> **Atualização 2026-10 (PR-07 — T2/T10/T17/T20/T21), normativa sobre o bloco acima:**
> - Enum novo **`plano_escolhido`** depois de `sinal_pago` (prob. 97%). Ordem do board e retrocesso:
>   `compararOrdemBoard` (`@/lib/etapas-deal`) e `isRetrocessoEtapa`/`deveMoverParaSinalPago`
>   (`@/lib/etapas-ordem`) — espelho do SQL `etapa_e_retrocesso`. Nunca comparar `ETAPA_ORDEM` à mão.
> - Config da coluna = `mergeDealStageConfig(overrides, regras)` → `DealStageDisplayConfig`
>   (`oculta`, `ganho`, `pedePlano`, `acaoPadrao`, `ordemConfigurada`). Exibição em
>   `etapas_deal_config`; comportamento em **`etapas_deal_regras`** (`salvarEtapaPipeline` preserva
>   as flags não informadas). Server: `getConfigEtapasDeal()`, `getEtapasGanho()`, `getRotulosEtapas()`.
> - Coluna com `pedePlano`: o board/editor abre `PlanoEscolhidoModal` ANTES de `moverDeal`; Cancelar = nada muda.
> - Rótulo de etapa em toast/aviso/modal: `labelEtapa(etapa, stageConfig)` — nunca a chave do enum.
> - Valor do card: resolver único `@/lib/valor-deal` (contratado > negociado > estimado; contrato
>   "aguardando plano" = "Sinal R$ X pago · total a definir"; desconto contra `valor_base_plano` e a
>   tabela configurada). Embed do contrato SEMPRE por `EMBED_CONTRATO_VALOR(_LEVE)` (1:1 = objeto).

---

## Família — Modelo de Experiência

Dois módulos coexistem:

| Módulo | Rota | Dados |
|---|---|---|
| Legado | `/families` | Supabase — usa campos opcionais de compatibilidade |
| Novo | `/familias-crm` | Supabase (`crm_experiencia` + `atletas` + `deals`) — usa campos novos obrigatórios |

O type `Family` em `src/types/family.ts` suporta ambos. Campos legado são opcionais:
`risk_level?`, `emotional_temperature?`, `nps_score?`, `alerts?`, `target_university?`, `contract_value_usd?`

Campos obrigatórios do modelo novo: `family_status`, `temperature`, `anxiety_level`, `satisfaction_level`, `perceived_risk`, `risk_profile`, `contract_value_brl`, `attention_records`, `crisis_records`.

Ver `docs/regras-de-negocio.md` para o modelo de risco e protocolo de crise.

---

## War Room — Dados e Componentes

> **Dados reais via Supabase.** Todos os mocks foram removidos. As queries estão centralizadas em `src/lib/war-room-queries.ts`.

### Recharts — type guard obrigatório em CustomLabel

```typescript
// PieLabelRenderProps tem campos opcionais — sempre fazer type guard:
const x = typeof props.x === "number" ? props.x : 0;
const y = typeof props.y === "number" ? props.y : 0;
```

---

## Analytics — Lógica de Período

- Fatias de `MOCK_REVENUE_MONTHS` (12 itens, ordem cronológica)
- `PERIOD_MONTHS: { "30d": 1, "90d": 3, "6m": 6, "12m": 12 }`
- `currentSlice = allMonths.slice(-months)`
- `previousSlice = allMonths.slice(-months*2, -months)`
- Delta: `Math.round(((cur - prev) / prev) * 100)` — null se `prev === 0`
- Quando `compareEnabled`, adicionar barras escuras `(ant.)` no BarChart

---

## Padrões de Código

### Tooltips customizados (Recharts)

```tsx
const CustomTooltip = ({ active, payload, label }: {
  active?: boolean;
  payload?: Array<{ name: string; value: number; color: string }>;
  label?: string;
}) => {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border border-[#1e2130] bg-[#0f1117] px-3 py-2 text-xs shadow-xl">
      {/* conteúdo */}
    </div>
  );
};
```

### MetricCard — variantes disponíveis

```typescript
variant: "default" | "hot" | "warm" | "cold" | "purple"
```

### WarRoomSectionCard — variantes

```typescript
variant: "default" | "danger" | "warning" | "success" | "blue" | "purple" | "indigo"
badge.variant: "danger" | "warning" | "success" | "neutral"
```

### Seções de página War Room

```tsx
<section>
  <p className="mb-3 text-xs font-semibold uppercase tracking-widest text-zinc-600">
    Nome da Seção
  </p>
  {/* conteúdo */}
</section>
```

### Testes de componente (Vitest + RTL + jest-axe)

- Rodar: `pnpm --filter @bolsa-atleta/engine test` (ou `test:watch`). CI: job **Component Tests CRM**.
- Arquivo `src/**/*.test.tsx` ao lado do componente (ex.: `components/ui/Button.test.tsx`), ambiente jsdom. Teste de função pura sem JSX pode ser `src/**/*.test.ts` (também roda).
- `vitest.setup.ts` repõe o que o RTL só faz sozinho com globais: `cleanup` entre testes e `IS_REACT_ACT_ENVIRONMENT = true` (sem ele o aviso "not wrapped in act(...)" some). Guard: `src/test/vitest-setup.test.ts`.
- Importe `describe/it/expect/vi` **de `"vitest"`** — não há globais (o `tsc --noEmit` e o `next build` checam os testes).
- Interação via `userEvent.setup()` + `await user.type/click` (nunca `fireEvent` para digitação).
- Acessibilidade: `expect(await axe(container)).toHaveNoViolations()` (matcher registrado em `vitest.setup.ts`; contraste de cor não é checado no jsdom).
- Teste não toca rede nem banco: server actions e Supabase entram como `vi.mock`.
- Tipos do `jest-axe` vêm de `src/test/jest-axe.d.ts` (o pacote não publica .d.ts; não instale `@types/jest-axe`, que traz os globais do Jest).
- Cobertura do contrato (T6): `components/ui/MoneyInput.test.tsx` (foco no MESMO nó a cada dígito, `7.800` → 7800, zero começa vazio, erro acessível) e `components/financeiro/contrato/ContratoForm.test.tsx` (form + `PlanoEscolhidoModal` com as actions mockadas: botão desabilitado com o motivo como descrição acessível, confirmação de entrada < R$ 100, Regra 3, valor que chega à action). Mexeu no form de dinheiro → rode os dois.

---

## Git

- Branch: sempre feature branches, nunca direto em `main`
- Commits: Conventional Commits (`feat:`, `fix:`, `refactor:`, `style:`, `chore:`)
- Remote: `https://github.com/LucasDEVBA/BAUSA.git`

---

## Estado Atual (Abr/2026)

### Implementado com dados reais (Supabase)

- [x] Pipeline Kanban — 14 estágios, valores BRL, next_action obrigatório, drag-drop, DealDetailSheet
- [x] Leads — Dashboard KPIs + Tabela com dados reais de form_submissions
- [x] War Room — Overview + Dashboard + 6 sub-páginas com queries Supabase
- [x] Analytics — período + comparação (parcelas + contratos reais)
- [x] Famílias legado (/families)
- [x] CRM Experiência das Famílias (/familias-crm) — novo modelo com risco/crise
- [x] Banco de Escolas (/escolas) — KPIs, filtros por tipo
- [x] Motor de Match (/matching) — score 0–100, algoritmo de 4 dimensões
- [x] Financeiro (/financeiro) — contratos, parcelas, confirmação de pagamento
- [x] Contrato editável de ponta a ponta (2026-10): sinal antes do plano, escolha do plano no board,
      edição/baixa/estorno/quitação por RPC `fin_*`, itens e custos por aluno, "Margem direta" real,
      `/contratos` com situações "Aguardando plano" e "Condições pendentes"
- [x] Integração Supabase completa (todos os mocks removidos)
- [x] Autenticação (Supabase Auth + middleware + requirePapel)
- [x] Server Actions para todas as operações de escrita
- [x] Dark theme completo em todas as páginas
- [x] Fluxo automatizado Lead → Pipeline (qualify-lead → auto-cria atleta + deal)

### Próximos passos

- [ ] Motor de Match com IA (Gemini) — substituir cálculo manual
- [ ] Testes (Vitest + React Testing Library) — infraestrutura pronta (ver "Testes de componente"); falta cobertura dos componentes
