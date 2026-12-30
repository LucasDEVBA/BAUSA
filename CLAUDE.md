# CLAUDE.md — BAUSA

> Instruções para o agente Claude Code neste repositório.
> Para contexto completo do produto, ver `CONTEXT.md`.

---

## ⚙️ Disciplina de Engenharia (LEIA ANTES DE CODAR)

**Princípio nº 1: Regression-safe by default** — tudo que está funcional DEVE continuar funcional, provado por checklist + guard de CI.

As **skills do Claude Code** em `.claude/skills/` são carregadas automaticamente conforme o tipo de tarefa e contêm os padrões + checklists anti-regressão obrigatórios:

| Skill | Quando usar |
|---|---|
| `bausa-cloud-function` | Criar/editar função em `functions/` |
| `bausa-supabase-migration` | Criar migration em `supabase/migrations/` |
| `bausa-crm-page` | Criar/editar página/action em `apps/crm/` |
| `bausa-scheduler-safety` | Tocar em scheduler de mensageria |
| `bausa-remarketing-dispatch` | Mexer na feature de re-marketing (aba `/remarketing`, CF `send-remarketing`, tabelas `remarketing_*`) |
| `bausa-gitflow-deploy` | Commit, PR, merge, deploy |

**Índice + princípios + runbook de incidentes:** `docs/ENGINEERING.md`. **Roadmap de features:** task list do projeto + `docs/ROADMAP.md`.

---

## Identidade do Projeto

**Produto:** Bolsa Atleta USA — assessoria exclusiva para bolsas esportivas em instituições americanas.
**URL:** https://bolsaatletausa.com
**Repositório:** https://github.com/LucasDEVBA/BAUSA
**Branch principal:** `main` (nunca commitar direto — sempre feature branches)

---

## Stack

| Camada | Tecnologia |
|--------|-----------|
| Frontend | Next.js 16 + React 19 + TypeScript + Tailwind CSS 4 |
| Componentes | shadcn/ui + Radix UI + Framer Motion |
| Formulários | React Hook Form + Zod |
| Estado servidor | TanStack Query |
| BaaS | Supabase (PostgreSQL + RLS + Webhooks) |
| Backend | Google Cloud Functions Gen2 (Node.js 22) |
| IA | Google Gemini 2.5 Flash |
| WhatsApp | Z-API |
| E-mail | Resend (primário) + Brevo (fallback) |
| CI/CD | GitHub Actions + Workload Identity Federation |
| Hospedagem | Vercel (frontend) + GCP us-central1 (functions) |

---

## Regras Inegociáveis

### Package manager
- Usar **pnpm** — monorepo com Turborepo. Não usar npm, yarn ou bun.

### TypeScript
- **strict mode está DESABILITADO** neste projeto (legado). Não habilitar sem alinhamento explícito com o usuário.
- Ainda assim, evitar `any` desnecessário.

### Git
- Conventional Commits: `feat:`, `fix:`, `style:`, `refactor:`, `perf:`, `test:`, `chore:`, `ci:`, `docs:`
- Nunca commitar direto na `main` ou `develop`
- Nunca commitar: `.env`, `.env.uat`, `.env.dev`, segredos, `node_modules`, build artifacts

### Segredos
- **NUNCA** hardcodar credenciais, API keys ou tokens
- Toda variável sensível via `.env` (frontend) ou `--update-env-vars` no deploy GCP

---

## Ambientes: DEV / UAT / PRD

```
feature/* ──────────→ develop ──────────→ main
    ↓                    ↓                  ↓
deploy manual         auto-deploy       aprovação manual
   DEV                  UAT                PRD
```

| Ambiente | Branch | Supabase Schema | GCP Functions | Vercel |
|----------|--------|-----------------|---------------|--------|
| **DEV** | `feature/*` | `dev` | `*-dev` | Preview local |
| **UAT** | `develop` | `uat` | `*-uat` | Preview Vercel |
| **PRD** | `main` | `public` | sem sufixo | Production |

**Detalhes completos:** `docs/ENVIRONMENTS.md`

---

## Git Flow

```
1. Criar branch:     git checkout -b feature/minha-feature
2. Desenvolver
3. Abrir PR para develop (CI: lint + validate)
4. Merge para develop → deploy automático em UAT
5. Validar em UAT (formulário, Cloud Functions, Sheets, WhatsApp)
6. Abrir PR de develop para main
7. Merge para main → aguardar aprovação manual em Actions
8. Aprovar → deploy PRD
```

---

## Arquitetura: Cloud Functions

Todas as funções: **Gen2**, **Node.js 22**, **us-central1**, **256Mi**, **--allow-unauthenticated** (org policy obriga).

| Pasta local | Nome PRD | Nome UAT | Trigger | Responsabilidade |
|-------------|----------|----------|---------|-----------------|
| `functions/send-messages/` | `messenger-service` | `messenger-service-uat` | Webhook Supabase INSERT | E-mails de confirmação (Resend/Brevo) |
| `functions/sync-leads/` | `sync-elite-leads` | `sync-elite-leads-uat` | Webhook Supabase INSERT | Sync → Google Sheets (cols A–BG) |
| `functions/qualify-lead/` | `lead-qualifier` | `lead-qualifier-uat` | Webhook Supabase INSERT | Qualificação IA via Gemini |
| `functions/send-whatsapp/` | `send-whatsapp` | `send-whatsapp-uat` | HTTP POST | Envio WhatsApp via Z-API (initial/followup_1/followup_2) |
| `functions/process-pending-whatsapp/` | `whatsapp-scheduler` | `whatsapp-scheduler-uat` | Cloud Scheduler (1x/hora) | Fila WhatsApp inicial — Bucket A ideal (22h, `initial`) + Bucket B timing alt (48h, `early_potential`/`late_timing`) |
| `functions/process-followup-whatsapp/` | `followup-scheduler` | `followup-scheduler-uat` | Cloud Scheduler (1x/hora) | Follow-ups 48h e 7 dias **só timing ideal** (fallback sem agendamento) |
| `functions/process-scheduled-followups/` | `process-scheduled-followups` | `process-scheduled-followups-uat` | Cloud Scheduler (diário 08:00 BRT) | Retomada `scheduled_return` em novembro p/ leads `muito_cedo` |
| `functions/retry-qualification/` | `retry-qualification` | `retry-qualification-uat` | Cloud Scheduler (diário) + HTTP `lead_id` | Reprocessa qualificação Gemini pendente/falha (também usado p/ recuperar lead órfão) |
| `functions/calendar-webhook/` | `calendar-webhook` | `calendar-webhook-uat` | Google Calendar Push Notification | Detecção instantânea de reunião + WhatsApp confirmação lead + CEO. **T14:** reunião de lead SEM deal (ou com deal parado em perdido/aguardando_timing/projeto_futuro) gera aviso in-app `reuniao_fora_pipeline` para CEO/CTO (só interno, best-effort, idempotente por CAS + `notificacoes.dedupe_key`, só a instância de PRD grava; link `/leads?lead=<id>`). Check `reuniao_sem_deal` no `monitor-health`. Guard: `tests/calendar-reuniao-fora-pipeline.test.js` |
| `functions/renew-calendar-watch/` | `renew-calendar-watch` | `renew-calendar-watch-uat` | Cloud Scheduler (cada 6 dias) | Renova watch channel do Google Calendar |
| `functions/automation-engine/` | `automation-engine` | `automation-engine-uat` | Cloud Scheduler (1x/hora, min 30) | Engine das automações do BAU Engine (`/automacoes`): materializa gatilhos de tempo + executa runs (tarefa/notificação/WhatsApp/deal/IA) com CAS e retry. Ação `ia_prompt` (Gemini resiliente, teto 10/tick, resultado SÓ interno — notificação/tarefa) requer `GEMINI_API_KEY` (config manual). Guards CI: `tests/automation-engine-eligibility.test.js` + `tests/automation-engine-ia.test.js` |
| `functions/meeting-transcripts/` | `meeting-transcripts` | `meeting-transcripts-uat` | Cloud Scheduler (a cada 2h, min 15) | Captura a transcrição nativa do Google Meet: acha o Doc anexado ao evento do Calendar (`deals.google_calendar_event_id`), exporta via Drive API (`drive.readonly`), resume via Gemini (opcional) e grava em `reunioes_transcricoes` (idempotente por `UNIQUE(google_event_id)`). Exibida no detalhe do lead/deal no Engine |
| `functions/sync-meta-spend/` | `sync-meta-spend` | `sync-meta-spend-uat` | Cloud Scheduler (diário 06:00 BRT) | Ingestão do gasto de Meta Ads (Marketing API, `level=campaign` + `time_increment=1`, com paginação). Grava **detalhe por campanha/dia** em `meta_ads_campanha` (UNIQUE data,campanha_id) + **rollup mensal** em `investimentos_marketing` (canal=meta, source=meta_api) — fonte única dos TOTAIS do CAC/DRE. `campanha_id` cruza com `form_submissions.utm_id` p/ ROI exato. Env vars: `META_ACCESS_TOKEN`, `META_AD_ACCOUNT_ID`, `META_GRAPH_VERSION`, `META_SYNC_MESES`, `SUPABASE_*`. **Config manual** (credenciais Meta não estão em secrets). Assume conta BRL. |
| `functions/meta-capi/` | `meta-capi` | `meta-capi-uat` | Cloud Scheduler (a cada 30 min, min 10/40) | **API de Conversões do Meta**: manda o evento `LeadQualificado` ao Pixel para cada cadastro **QUENTE/MORNO** qualificado nos últimos ~7 dias (o Meta recusa evento de site mais velho). Valor QUENTE=300 / MORNO=100 BRL. CAS em `form_submissions.meta_capi_lq_sent_at` (marca antes de enviar; falha volta à fila, teto 5 tentativas em `meta_capi_lq_tentativas`), dedup no Meta por `event_id=lq_<id>`. **Só dados do RESPONSÁVEL** (e-mail/telefone/nome/cidade/UF/CEP/país com SHA-256 + `_fbp`/`_fbc`/IP/navegador sem hash) — **nunca do atleta (menor)**. Sinais capturados no envio do form (`meta_fbp`, `meta_fbc`, `ip_address` via `/api/client-context`). **Duas travas:** sem `META_PIXEL_ID`+`META_CAPI_TOKEN` não envia nada (heartbeat `configurado=false`); fora de PRD só envia com `META_TEST_EVENT_CODE`. Heartbeat `meta_capi_last_tick_at` + check `meta_capi_frescor`. `{dry_run:true}` monta sem enviar. Guard CI: `tests/meta-capi-invariants.test.js`. **Config manual** (token gerado no Gerenciador de Eventos). |
| `functions/billing-reminders/` | `billing-reminders` | `billing-reminders-uat` | Cloud Scheduler (diário 09:00 BRT) | Régua de cobrança (D-3 a D+15) sobre `parcelas` previsto/atrasado de contrato ativo. 1 marco por parcela/tick, CAS por coluna `regua_<marco>_at` (idempotente). **NÃO é outreach de lead** — não usa classe Gemini; elegibilidade = parcela em aberto + contrato ativo + marco não enviado. Texto editável em `regua_mensagens`. Envia via `send-whatsapp` (custom) + `send-messages` (customEmail); notifica CEO no D+7/D+15. Guard CI: `tests/billing-reminders-invariants.test.js`. **Nasce pausada.** |
| `functions/calendar-lead-events/` | `calendar-lead-events` | `calendar-lead-events-uat` | HTTP POST (Engine, `x-webhook-secret` obrigatório) | **Read-only** (`calendar.readonly`): lista os eventos do Calendar do CEO que casam com UM lead (attendee por e-mail OU telefone tail-10 na descrição — mesmo matching do `calendar-webhook`), janela −180d/+120d, flag `temTranscricaoAnexada`. Usado pela UI de **relink** da aba Reunião (`reunioes-relink.ts`): CEO enxerga todas as reuniões do lead e religa o deal ao evento correto pós-remarcação. Env vars Google = **config manual pós-1º deploy** (copiar da `calendar-webhook`). Engine: `CALENDAR_LEAD_EVENTS_URL` no Vercel. |
| `functions/fluxo-engine/` | `fluxo-engine` | `fluxo-engine-uat` | HTTP POST (borda: `zapi-inbox`/`instagram-webhook`) + Cloud Scheduler (1x/hora) | Motor dos **Fluxos** (`/fluxos` — o "ManyChat próprio"). Canal-agnóstico: o mesmo fluxo roda WhatsApp e Instagram. Casa o gatilho, cria/retoma execução com CAS (`lock_until` + `UNIQUE(fluxo_id, contato_id, dedupe_key)`), executa a cadeia de blocos e grava tudo em `fluxo_eventos` (fonte única das métricas). **Duas travas independentes de envio:** (1) `CANAIS_ENVIO` derivado da presença das env vars — sem `INSTAGRAM_TOKEN` o canal IG não envia; (2) gate `fluxos_escopo` em `configuracoes_sistema` (`desligado`/`lista`/`global`), **fail-closed** — erro de leitura = desligado. Guard CI: `tests/fluxo-engine-invariants.test.js`. **Também roda o chatbot de boas-vindas do WhatsApp** (`boas-vindas.js`, controlado na aba Automações → Chatbot) — ver bloco "Chatbot de boas-vindas" abaixo — **e a confirmação de presença da reunião** (`confirmacao-presenca.js`, mesma aba) — ver bloco "Confirmação de presença" abaixo |
| `functions/instagram-webhook/` | `instagram-webhook` | `instagram-webhook-uat` | Webhook Meta (GET handshake + POST assinado) | Borda de entrada do Instagram. **Público por exigência da Meta** (não pode ter secret na URL) — a assinatura **HMAC SHA-256 sobre o corpo CRU** (`req.rawBody`, `timingSafeEqual`) é a única prova de origem, **fail-closed sem `INSTAGRAM_APP_SECRET`**. Traduz comentário/DM/story/menção em evento e repassa ao `fluxo-engine`. **Nunca envia mensagem** (quem envia é a engine, que tem os dois gates). Ignora eventos da própria conta (anti-loop). Guard CI: `tests/instagram-webhook-invariants.test.js` |

**Auth entre serviços:** header `x-webhook-secret` em todos os webhooks.

**Schema por ambiente:** `SUPABASE_SCHEMA` env var nas funções: `public` (PRD), `uat` (UAT), `dev` (DEV).
- Headers REST: `Accept-Profile` para GETs, `Content-Profile` para PATCHes.

**Padrão de log:** JSON estruturado em todas as funções:
```js
console.log({ level: 'info', action: 'qualify_lead', submissionId, classification })
```

---

## Banco de Dados: `form_submissions`

**Schemas:** `public` (PRD), `uat` (UAT), `dev` (DEV) — mesma estrutura em todos.
**Chave única:** `UNIQUE(email, athlete_name)` — mesmo atleta não duplica.

**Colunas de qualificação críticas:**
- `qualified` (boolean)
- `qualification_classification` — `QUENTE`, `MORNO` ou `FRIO`
- `qualification_reason` — justificativa 2–4 frases
- `qualified_at` (timestamptz)
- `whatsapp_sent_at` (timestamptz) — preenchido mesmo em falha (evita loop infinito)

**Colunas de follow-up (migration `20260308131630`):**
- `followup_1_sent_at` (timestamptz) — quando o follow-up de 48h foi enviado
- `followup_2_sent_at` (timestamptz) — quando o follow-up de 7 dias foi enviado
- `meeting_scheduled` (boolean) — reunião detectada via Google Calendar API
- `meeting_scheduled_at` (timestamptz) — quando a reunião foi detectada

**Coluna internacional (migration `20260314000000`):**
- `address_country` (text, default `'BR'`) — país do lead (código ISO 3166-1 alfa-2)

**Colunas de timing (migration `20260515000000`):**
- `timing_status` — `ideal` (default), `muito_cedo` (`school_year=before_7th`) ou `tarde_demais` (`school_year=graduated_2plus`)
- `scheduled_followup_at` (timestamptz) — só `muito_cedo`: 1º nov do ano civil seguinte (retoma contato)
- `scheduled_followup_sent_at` (timestamptz) — quando o `scheduled_return` foi enviado
- Enum `status_deal` ganhou valor `aguardando_timing` (entre `lead` e `reuniao_marcada`)

**Colunas de aprovação manual (migration `20260810193531`):**
- `aprovacao_status` — `pendente` | `aprovado` | `reprovado` (NULL = FRIO ou pré-feature)
- `aprovacao_decidida_por` (uuid), `aprovacao_decidida_em` (timestamptz), `aprovacao_motivo` (text)
- **Gate humano (2026-08-10):** QUENTE/MORNO nascem `pendente` na CF `qualify-lead` (sem auto-promoção)
  e só entram no pipeline + outreach após `aprovarLead` no Engine (fila no War Room/Leads).
  Reprovado = sem pipeline, sem mensagens. Toggle `aprovacao_manual` em /automacoes
  (desligado = fluxo 100% automático antigo). FRIO nunca entra na fila.

> ⚠️ **INVARIANTE CRÍTICO (incidentes 2026-05-15/18):** todo scheduler de
> elegibilidade DEVE filtrar `qualification_classification IN (QUENTE,MORNO)`
> **E** o `timing_status` correto **E** (desde 2026-08-10) `aprovacao_status = 'aprovado'`
> nos buckets de outreach inicial/retomada. O guard `tests/scheduler-eligibility.test.js`
> (job CI `Scheduler Eligibility Invariants`) bloqueia o merge se um filtro sumir.
> Fluxo `ideal` ≠ fluxo `muito_cedo`/`tarde_demais` — nunca devem se misturar.
>
> ⚠️ **Gate Z-API antes do CAS (incidente 13/11→08/12/2026, assinatura vencida):**
> `process-pending-whatsapp`, `process-followup-whatsapp` e a `automation-engine`
> (runs com ação de WhatsApp) consultam `send-whatsapp` `GET ?action=status` e,
> com `connected`/`smartphoneConnected` ≠ `true` ou erro, NÃO marcam `*_sent_at`
> (scheduler aborta o tick; engine adia o run sem claim). O `send-whatsapp`
> responde **503** só quando a Z-API recusou por assinatura/conexão e NENHUM
> destinatário pode ter recebido; aí o chamador reconsulta o `/status` e, com a
> instância fora, desfaz o CAS daquele lead e para (conectada = problema do
> número, a marcação fica). 5xx/timeout é ambíguo: o CAS fica. Na volta da
> Z-API a fila acumulada sai sozinha — queda longa e o CEO não quer o lote?
> Pausar os jobs ANTES de reconectar. Guard: `tests/zapi-status-gate.test.js`.

**Regra de negócio — fila WhatsApp inicial — Bucket A timing ideal (22h):**
```sql
qualification_classification IN ('QUENTE', 'MORNO')
AND qualified_at IS NOT NULL
AND qualified_at < NOW() - INTERVAL '22 hours'
AND whatsapp_sent_at IS NULL
AND (timing_status IS NULL OR timing_status = 'ideal')   -- template: initial
AND aprovacao_status = 'aprovado'                        -- gate humano
```

**Regra de negócio — fila WhatsApp — Bucket B timing alternativo (48h):**
```sql
qualification_classification IN ('QUENTE', 'MORNO')   -- FRIO nunca recebe
AND qualified_at < NOW() - INTERVAL '48 hours'
AND whatsapp_sent_at IS NULL
AND timing_status IN ('muito_cedo', 'tarde_demais')
AND aprovacao_status = 'aprovado'                     -- gate humano
-- muito_cedo  → template early_potential + deal etapa aguardando_timing
-- tarde_demais → template late_timing  + deal etapa perdido (motivo_perda=timing)
```

**Regra de negócio — follow-up 1 (48h):**
```sql
qualification_classification IN ('QUENTE', 'MORNO')
AND whatsapp_sent_at < NOW() - INTERVAL '48 hours'
AND followup_1_sent_at IS NULL
AND meeting_scheduled IS NOT TRUE
AND (timing_status IS NULL OR timing_status = 'ideal')   -- timing alt NÃO recebe follow-up
```

**Regra de negócio — follow-up 2 (7 dias):**
```sql
qualification_classification IN ('QUENTE', 'MORNO')
AND whatsapp_sent_at < NOW() - INTERVAL '7 days'
AND followup_1_sent_at IS NOT NULL
AND followup_2_sent_at IS NULL
AND meeting_scheduled IS NOT TRUE
AND (timing_status IS NULL OR timing_status = 'ideal')
```

**Regra de negócio — scheduled_return (retomada em novembro, só `muito_cedo`):**
```sql
timing_status = 'muito_cedo'
AND scheduled_followup_at <= NOW()
AND scheduled_followup_sent_at IS NULL
AND aprovacao_status = 'aprovado'   -- gate humano
-- cron process-scheduled-followups-daily → template scheduled_return
```

> Follow-ups 1/2 não filtram `aprovacao_status` diretamente: exigem
> `whatsapp_sent_at IS NOT NULL`, que só acontece após aprovação.

---

## Google Sheets — Layout (Página1, colunas A–BG)

Colunas críticas para matching de linha (identificação de duplicatas):
- **Col E (índice 4):** `athlete_name` ⭐
- **Col I (índice 8):** `email` ⭐

Colunas de qualificação (preenchidas por `qualify-lead`):
- **Col A (índice 0):** Qualificado SIM/NÃO
- **Col B (índice 1):** Motivo da qualificação

Colunas de endereço:
- **Cols AG–AM:** CEP, Rua, Número, Complemento, Bairro, Cidade, UF
- **Col AV:** País (`address_country`, ISO 3166-1 alfa-2, default `BR`)

Colunas de status de comunicação:
- **Col AN:** WhatsApp enviado SIM/NÃO | **Col AO:** Data envio WhatsApp
- **Col AP:** Follow-up 1 enviado SIM/NÃO | **Col AQ:** Data Follow-up 1
- **Col AR:** Follow-up 2 enviado SIM/NÃO | **Col AS:** Data Follow-up 2
- **Col AT:** Reunião agendada SIM/NÃO | **Col AU:** Data detecção reunião

Colunas de tracking e atribuição (preenchidas pelo formulário):
- **Col AW:** UTM Source | **Col AX:** UTM Medium | **Col AY:** UTM Campaign
- **Col AZ:** UTM Content | **Col BA:** UTM Term
- **Col BB:** Referrer URL | **Col BC:** Landing URL
- **Col BD:** Session ID | **Col BE:** CTA Source (hero/final/header)
- **Col BF:** Device Type (mobile/tablet/desktop) | **Col BG:** Form Started At

---

## Frontend: Páginas

| Arquivo | Descrição |
|---------|-----------|
| `src/pages/Index.tsx` | Landing page — 13 seções com lazy loading, totalmente traduzida (PT/EN/ES) |
| `src/pages/Forms.tsx` | Formulário multi-etapas (~1450 linhas, 14 steps, Zod, suporte internacional) |
| `src/pages/Links.tsx` | Hub de links (Instagram, YouTube, etc.), traduzida (PT/EN/ES) |
| `src/pages/NotFound.tsx` | Página 404 |

**Internacionalização (i18n):**
- Sistema próprio via React Context: `src/i18n/index.tsx` + `LanguageProvider`
- 3 idiomas: PT 🇧🇷, EN 🇺🇸, ES 🇪🇸 — arquivos `src/i18n/translations/{pt,en,es}.ts`
- Hook `useLanguage()` + função `t("chave.aninhada")` em todos os componentes
- `LanguageSelector` no Header (desktop + mobile) e no Forms

**Ordem das seções em Index.tsx:**
Header → HeroSection → UniversityCarousel → WhatIsEEISection → SAFEMethodSection → TestimonialsCarousel → WhyHighSchoolSection → HowWeWorkSection → FounderSection → InstitutionalRecognitionSection → ParentTestimonialsSection → FinalCTA → Footer

**Formulário (Forms.tsx — 14 steps):**
- Step 0: Intro Stage 1
- Step 1: Dados atleta (nome/data/whatsapp/série) — WhatsApp via `FormPhoneInput` (internacional)
- Step 2: Escola (escola/cidade/modelo)
- Step 3: Esporte (posição/clubes/conquistas/instagram/vídeo)
- Step 4–5: Auto-advance (momento início, direção projeto)
- Step 6: Intro Stage 2
- Step 7: Acadêmico (desempenho/inglês)
- Step 8–11: Auto-advance (comportamental, comprometimento, decisão familiar, investimento)
- Step 12: Dados responsável — Telefone via `FormPhoneInput` (internacional)
- Step 13: Endereço — `CountrySelect` + fluxo BR (CEP/ViaCEP) ou internacional (cidade + postal code opcional)

**Padrões do formulário:**
- Estado salvo em localStorage: chave `bolsa_atleta_form_draft_v2`
- Supabase client importado dinamicamente dentro do `onSubmit` (evita erro de hydration)
- Schema-awareness: `VITE_SUPABASE_SCHEMA` determina schema usado no upsert
- Upsert com `onConflict: 'email,athlete_name'`
- Campo `country` (default `'BR'`) com validação condicional via Zod `superRefine`
- `address_country` enviado ao Supabase em todos os casos

---

## Qualificação Gemini — Classificador v2 (2026-08-25)

Spec "Classificador Automático de Leads v1.0" — prompt VERSIONADO no código
(`SYSTEM_PROMPT_V2` em `functions/qualify-lead`, `prompt_version`), score
auditável 0-100 por **TIER de profissão** (A=70 / B=45 / C=20) + sinais de
reforço/alerta, **5 estados** de classificação e **segunda passagem**
adversarial na faixa do meio. Guard: `tests/qualificacao-v2-invariants.test.js`.

| Estado | Significado |
|--------|-------------|
| QUENTE | score ≥ corte_quente (default 70) |
| MORNO | corte_frio ≤ score < corte_quente (passa por auditoria adversarial) |
| FRIO | score < corte_frio (default 40) — pessoa real, baixa plausibilidade |
| INVALIDO | dado sujo (regex em código = gate duro) ou injeção de prompt |
| INCOMPLETO | profissão/faixa ausentes — decidido em CÓDIGO (T19), não pelo modelo |

- **INVALIDO/INCOMPLETO nunca são "qualificados"** (`qualified` = só QUENTE/
  MORNO) e ficam fora de pipeline/outreach (schedulers filtram IN (QUENTE,MORNO)).
- **Prioridade estratégica** (ALTA/MEDIA/PADRAO) é eixo ESPORTIVO independente —
  nunca altera o score financeiro (lead FRIO + prio ALTA = rota bolsa/parceria).
- Campos gravados: `score_financeiro`, `tier_profissao`, `sinais_reforco`,
  `sinais_alerta`, `prioridade_estrategica`, `acao_recomendada`,
  `prompt_version`, `desfecho_real` (loop de aprendizado — setado pelo
  moverDeal em contrato_assinado+/perdido).
- **Config `qualificacao_v2`** (editável em /automacoes): `cotacao_usd`
  (atualizar semanalmente), `renda_minima_mensal`, `corte_ibge`,
  `corte_quente`, `corte_frio`, `system_prompt` (override; vazio = código).
  Os CORTES mandam na faixa — funil ajustável sem mexer em prompt.
- Dados do lead entram sanitizados entre `<dados_lead>` (anti-injeção;
  tentativa de instrução → INVALIDO).
- **Gate de completude em código (T19, 2026-10-08):** profissão (1º ou 2º
  responsável, ≥2 letras) + faixa (um dos 6 códigos) presentes → nunca
  INCOMPLETO (INCOMPLETO do modelo vira FRIO com teto `corte_frio − 1` e
  `sinal_alerta`); ausentes → sempre INCOMPLETO (INVALIDO precede). Aplicado
  antes e depois da 2ª passagem; 2ª passagem INCOMPLETO é descartada. Resposta
  sem o campo `classificacao` → `qualification_pending` + retry (nunca classe
  inventada).
- **Idade incoerente com a série (T23) é ALERTA, nunca INVALIDO:** o modelo
  recebe `idade_atleta: não informado` e o código grava o `sinal_alerta`.
  Tabela série → idade em 3 lugares travados por guard: formulário,
  `qualify-lead` (`tests/nascimento-serie-paridade.test.js`) e banco
  (`tests/nascimento-banco-paridade.test.js`).
- **Trava de nascimento no banco (T23, migration
  `*_form_submissions_validar_nascimento.sql`):** trigger
  `fs_validar_nascimento_anon_trg` **só no INSERT do role `anon`** (o
  formulário) em public/uat/dev, com a função `public.fs_motivo_nascimento_invalido`
  (folga de 1 ano e referência = amanhã em BRT → nunca mais estrita que o
  front); recusa com `23514` e a mesma mensagem PT do front. CFs
  (service_role) e Engine (authenticated) nunca são travados por dado legado;
  falha interna da validação aceita o envio com WARNING. A edge function
  legada `form-handler` valida pela MESMA função (RPC).
- **Requalificação em massa**: `retry-qualification` modo
  `{mode:'requalify', cutoff:ISO, limit}` — cursor por `qualified_at`,
  retomável; decisão humana (aprovado/reprovado) NUNCA sobrescrita.

**Config Gemini obrigatória (v2):**
```js
temperature: 0,          // spec: não negociável
maxOutputTokens: 2048,   // 600 da spec truncaria (thinking do 2.5-flash)
responseMimeType: 'application/json'
```

---

## Faixas de Investimento — Mapeamento

| Código | Valor formatado |
|--------|----------------|
| `15k-20k` | US$ 15.000 a US$ 20.000/ano ≈ R$ 7.500 a R$ 10.000/mês |
| `20k-30k` | US$ 20.000 a US$ 30.000/ano ≈ R$ 10.000 a R$ 15.000/mês |
| `30k-40k` | US$ 30.000 a US$ 40.000/ano ≈ R$ 15.000 a R$ 20.000/mês |
| `40k-50k` | US$ 40.000 a US$ 50.000/ano ≈ R$ 20.000 a R$ 25.000/mês |
| `50k-70k` | US$ 50.000 a US$ 70.000/ano ≈ R$ 25.000 a R$ 35.000/mês |
| `over-70k` | Acima de US$ 70.000/ano ≈ acima de R$ 35.000/mês |

---

## Comandos Úteis

```bash
# Desenvolvimento (monorepo pnpm + Turborepo)
pnpm dev              # Dev server ambos os apps
pnpm dev:web          # Só site público (localhost:3000)
pnpm dev:engine       # Só BAUSA Engine
pnpm build            # Build produção
pnpm lint             # ESLint

# Supabase
supabase link --project-ref nikrlikwghqcxcjzthmc
supabase db push
supabase functions deploy form-handler

# Cloud Scheduler (aceita dev, uat, prd — sem argumento = prd)
bash infra/scheduler.sh prd   # PRD (produção)
bash infra/scheduler.sh uat   # UAT (staging)
bash infra/scheduler.sh dev   # DEV (testes)

# Deploy manual de emergência — Cloud Function PRD
gcloud functions deploy lead-qualifier \
  --gen2 --runtime=nodejs22 --region=us-central1 \
  --source=functions/qualify-lead \
  --entry-point=qualifyLead \
  --trigger-http --allow-unauthenticated \
  --timeout=120s --memory=256Mi \
  --update-env-vars WEBHOOK_SECRET=$WEBHOOK_SECRET \
  --project=elite-portal-forms

# Pausar/reativar schedulers de produção (emergência)
gcloud scheduler jobs pause process-followup-job --location=us-central1 --project=elite-portal-forms
gcloud scheduler jobs pause process-whatsapp-job --location=us-central1 --project=elite-portal-forms
gcloud scheduler jobs resume process-followup-job --location=us-central1 --project=elite-portal-forms
gcloud scheduler jobs resume process-whatsapp-job --location=us-central1 --project=elite-portal-forms

# SQL — resetar fila WhatsApp (emergência)
# UPDATE public.form_submissions SET whatsapp_sent_at = NOW()
# WHERE whatsapp_sent_at IS NULL AND qualified_at IS NOT NULL
# AND qualification_classification IN ('QUENTE', 'MORNO');

# Limpar dados de UAT/DEV (sem impacto em PRD)
# TRUNCATE TABLE uat.form_submissions;
# TRUNCATE TABLE dev.form_submissions;
```

---

## Deploy CI/CD

| Workflow | Trigger | Ambiente | Aprovação |
|----------|---------|----------|-----------|
| `ci.yml` | PR para main/develop | — | Auto |
| `deploy-functions-uat.yml` | Push develop + functions/** | UAT | Auto |
| `deploy-supabase-uat.yml` | Push develop + supabase/** | UAT | Auto |
| `deploy-functions.yml` | Push main + functions/** | PRD | Auto (branch policy: só `main`) |
| `deploy-supabase.yml` | Push main + supabase/** | PRD | Auto (branch policy: só `main`) |

> **Branch policy (2026-05-18):** environment `prd` só deploya de `main`, `uat` só de `develop`. **Não há required reviewers** (decisão consciente — ver Pendências). O gate de qualidade é o CI + review de PR + validação UAT.

> **Gitflow — nunca use `--delete-branch` em PR `develop→main`** (a flag deleta a HEAD do PR, que é `develop`, branch permanente — incidente 2026-05-17, develop foi restaurado de main). `--delete-branch` só em feature branches.

### Guard de invariantes dos schedulers (anti-regressão)

Job CI **`Scheduler Eligibility Invariants`** (`tests/scheduler-eligibility.test.js`, `node:test` zero-deps) bloqueia o merge se `process-pending-whatsapp` ou `process-followup-whatsapp` deixar de filtrar `qualification_classification IN (QUENTE,MORNO)` ou o `timing_status` correto. Criado após 2 incidentes da mesma classe (filtro de elegibilidade ausente). Rodar local: `node --test tests/*.test.js`.

**IMPORTANTE:** Usar `--update-env-vars` (nunca `--set-env-vars`) para não sobrescrever variáveis existentes na função.

> **Infra de deploy (17/11/2026):** o GCF Gen2 aposentou o `nodejs20` (todo deploy falhava com "nodejs20 is not a supported runtime") → workflows em `--runtime=nodejs22`; funções já no ar seguem rodando até o próximo deploy. O Supabase CLI fica **fixado em 2.122.1** nos workflows: a v3 passou a mirar o banco local por padrão e o `db push` quebrou. Subir de versão só de propósito.

---

## Variáveis de Ambiente — Referência Rápida

### Frontend (Vercel — bausa-web)
- `NEXT_PUBLIC_SUPABASE_URL` — URL do projeto Supabase
- `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` — Anon key pública
- `NEXT_PUBLIC_SUPABASE_SCHEMA` — `uat` em Preview, omitir em PRD (usa `public`)
- `NEXT_PUBLIC_GTM_ID` — Google Tag Manager (`GTM-5J87JXSR`)
- `SERVICE_ACCOUNT_EMAIL` + `SERVICE_ACCOUNT_PRIVATE_KEY` — Google Calendar API (agendamento)
- `GOOGLE_CALENDAR_ID` — Calendar do CEO
- `SUPABASE_URL` + `SUPABASE_SERVICE_KEY` — API route /agendar (server-side)
- `SEND_WHATSAPP_URL` + `WEBHOOK_SECRET` — Envio WhatsApp via Cloud Function
- `MEETING_TRANSCRIPTS_URL` — CF meeting-transcripts (transcrição sob demanda na aba Reunião; sem ela a UI degrada com erro claro)
- `CEO_WHATSAPP` — Número do CEO para notificações (`5571991461565`)

### Cloud Functions (GCP)
- `WEBHOOK_SECRET` — todas as funções (diferente por ambiente: `_UAT`, `_DEV`)
- `SUPABASE_SCHEMA` — `public` em PRD, `uat` em UAT, `dev` em DEV
- `GEMINI_API_KEY` — qualify-lead; automation-engine (opcional — habilita a ação de IA `ia_prompt`; sem ela o run marca erro claro)
- `SUPABASE_URL` + `SUPABASE_SERVICE_KEY` — qualify-lead, process-pending, process-followup, calendar-webhook, meeting-transcripts
- `SPREADSHEET_ID` + `SERVICE_ACCOUNT_EMAIL` + `SERVICE_ACCOUNT_PRIVATE_KEY` — qualify-lead, sync-leads, calendar-webhook, renew-calendar-watch
- `ZAPI_INSTANCE_ID` + `ZAPI_TOKEN` + `ZAPI_CLIENT_TOKEN` — send-whatsapp, calendar-webhook
- `RESEND_API_KEY` + `BREVO_API_KEY` + `FROM_EMAIL` + `INTERNAL_EMAIL` + `LOGO_URL` — send-messages
- `SEND_WHATSAPP_URL` + `SYNC_LEADS_URL` — process-pending, process-followup, calendar-webhook
- `GOOGLE_CALENDAR_ID` + `SERVICE_ACCOUNT_EMAIL` + `SERVICE_ACCOUNT_PRIVATE_KEY` — process-followup, calendar-webhook, renew-calendar-watch, meeting-transcripts (+ `GEMINI_API_KEY` opcional p/ resumo)
- `CEO_WHATSAPP` — calendar-webhook (notificação ao CEO); fluxo-engine (**opcional** — aviso de handoff do chatbot de boas-vindas e avisos "Reunião remarcada"/"sem confirmação" da confirmação de presença no WhatsApp do CEO; sem ela o aviso fica só no sino do Engine)
- `CALENDAR_WEBHOOK_URL` — fluxo-engine (**opcional, config manual**: URL da CF `calendar-webhook` do ambiente). A confirmação de presença chama `action=liberar` nela para apagar o evento de quem remarcou; sem ela o horário não é liberado e o CEO recebe "Libere manualmente"
- `CALENDAR_WEBHOOK_URL` — renew-calendar-watch (URL do webhook para registrar no Google)
- `FLUXO_ENGINE_URL` — zapi-inbox, instagram-webhook (borda → motor de fluxos)
- `META_PIXEL_ID` + `META_CAPI_TOKEN` (+ `META_TEST_EVENT_CODE` para validar, `META_GRAPH_VERSION` opcional) — meta-capi. **Config manual.** O token é o da API de Conversões gerado no Gerenciador de Eventos (Pixel → Configurações), **diferente** do `META_ACCESS_TOKEN` (ads_read) do sync-meta-spend. Em UAT o `META_TEST_EVENT_CODE` é obrigatório (sem ele a CF recusa enviar).
- `INSTAGRAM_TOKEN` + `INSTAGRAM_APP_SECRET` + `IG_USER_ID` + `INSTAGRAM_VERIFY_TOKEN` — instagram-webhook, fluxo-engine. **Config manual** (dependem do App Review + geração de token no console da Meta). **Ausentes = canal IG não envia** — é o gate de canal, não um bug.
  - `IG_USER_ID` aceita **lista separada por vírgula** e deve conter os **dois** ids da conta: o profissional (`user_id`, ex. `17841453972885804`) e o de escopo de app (`id`, ex. `28151758617769310`). Pegue os dois de uma vez: `GET graph.instagram.com/v23.0/me?fields=id,user_id`. A doc da Meta se contradiz sobre qual chega em `entry.id` — por isso aceitamos os dois.
  - ⚠️ **Sem `IG_USER_ID` o webhook descarta todo evento** (fail-closed do anti-loop, log `ig_user_id_ausente`). É proposital: sem saber quem somos, qualquer evento pode ser o eco da nossa própria mensagem e a conta passa a conversar sozinha. Mas **é config obrigatória em PRD** — o CI não injeta essa env var.

### GitHub Secrets
- `GCP_WORKLOAD_IDENTITY_PROVIDER` + `GCP_SERVICE_ACCOUNT` — deploy WIF
- `WEBHOOK_SECRET` — PRD
- `WEBHOOK_SECRET_UAT` — UAT
- `WEBHOOK_SECRET_DEV` — DEV
- `SUPABASE_ACCESS_TOKEN` + `SUPABASE_PROJECT_ID` — migrations

---

## Infraestrutura

| Item | Valor |
|------|-------|
| GCP Project ID | `elite-portal-forms` |
| Região GCP | `us-central1` |
| Supabase Project ID | `nikrlikwghqcxcjzthmc` |
| Frontend | Vercel (free tier) |

## Projetos Relacionados

| Projeto | Localização | Propósito |
|---------|-------------|-----------|
| **BAUSA Engine** | `apps/crm` | Plataforma de operações (Next.js 16, dark theme, Recharts) — consome o mesmo Supabase |
| **Site Público** | `apps/web` | Landing page + Formulário + i18n (PT/EN/ES) |
| **Cloud Functions** | `functions/` | 8 funções GCP Gen2 (emails, sheets, qualificação, WhatsApp, calendar webhook) |
| **Database** | `packages/database` | Tipos, actions e auth compartilhados |

O BAUSA Engine é a plataforma de operações usada pelo CEO/Head. Compartilha o mesmo banco Supabase e usa os mesmos server actions. Documentação específica: `apps/crm/CLAUDE.md`.

---

## Roadmap — Status Atual

**Ver `docs/ROADMAP.md` para detalhes completos de cada fase.**

| Fase | Descrição | Status |
|------|-----------|--------|
| ✅ DEV/UAT/PRD | Ambientes isolados com schemas Supabase + aprovação PRD | Implementado 2026-03-09 |
| ✅ **i18n PT/EN/ES** | Sistema completo de internacionalização no frontend | Implementado 2026-03-14 |
| ✅ **Suporte Internacional** | Formulário com telefone E.164, country select e endereço adaptativo | Implementado 2026-03-14 |
| ✅ **CRM Fase 1 — Base** | Auth RBAC, schema CRM (20 migrations), audit trail, configurações | Implementado 2026-04-01 |
| ✅ **CRM Fase 2 — Comercial** | Lead Score, Pipeline Kanban, Contratos, Tarefas, Notificações | Implementado 2026-04-01 |
| ✅ **CRM Fase 3 — Experiência** | CRM pós-venda, handoff automático, temperatura, escalonamento | Implementado 2026-04-01 |
| ✅ **CRM Fase 4 — Inteligência** | Banco de Escolas, Motor de Match SQL, estratégias por atleta | Implementado 2026-04-01 |
| ✅ **CRM Fase 5 — War Room** | Dashboard executivo, KPIs, alertas automáticos, relatórios | Implementado 2026-04-01 |
| ✅ **CRM Fase 6 — Integrações** | WhatsApp manual, convite reunião, calendário, estrutura completa | Implementado 2026-04-01 |
| ✅ **CRM Fase 7 — Complementos** | Documentos, FAQ (10 artigos seed), indicações, configurações admin | Implementado 2026-04-01 |
| ✅ **Tracking & Pixels** | GTM + GA4 + Meta Pixel + UTM capture + form events + CTA tracking | Implementado 2026-04-10 |
| ✅ **SEO Multilíngue** | Metadata traduzida PT/EN/ES, og:locale, hreflang, BreadcrumbList JSON-LD | Implementado 2026-04-10 |
| ✅ **Lead Attribution** | 11 colunas tracking no Supabase + Sheets (AW-BG), analytics no Engine | Implementado 2026-04-10 |
| ✅ **Calendar Webhook** | Detecção instantânea de reunião + WhatsApp confirmação lead + CEO | Implementado 2026-04-10 |
| ✅ **UTM Generator** | Gerador de links UTM no Engine com 10 presets | Implementado 2026-04-10 |
| ✅ **Classificação por Timing** | 3 fluxos por `school_year`: ideal (normal), `muito_cedo` (early_potential + retomada nov), `tarde_demais` (late_timing + perdido). Coluna `aguardando_timing` no Pipeline | Implementado 2026-05-15 |
| ✅ **Guard anti-regressão schedulers** | CI `node:test` que bloqueia merge se filtro classe/timing sumir dos schedulers (após 2 incidentes) | Implementado 2026-05-18 |
| ✅ **Engine: Design System Apple + Meu Perfil + Gestão de Usuários** | Tema claro/escuro + liquid glass; `/perfil` (nome/senha/foto via Storage `avatars`); aba Usuários em Configurações (CEO cria/edita papel/ativo) | Implementado 2026-06 |
| ✅ **Papel `cto` (= CEO)** | Papel RBAC com permissões idênticas ao CEO — `getUserPapel()`/`get_user_papel()` resolvem `cto→ceo`; distinto só na exibição (migration `20260619034922`) | Implementado 2026-06-19 |
| ✅ **Redesign2 premium (todas as telas)** | Design system v2 light-first (brandbook BAU) propagado a TODAS as telas do Engine: PageHeader (dense+HeaderMenu ⋯ nas dashboards), StatCard, Card glass, ScrollList (listas em card de altura fixa), hub `/sistema`, tipografia −2px/spacing enxuto | Implementado 2026-07 (PRs #157–#168) |
| ✅ **Automações (builder + engine + runs)** | `/automacoes`: builder gatilho→condições→ações (CEO); CF `automation-engine` (Cloud Scheduler 1x/h min 30) executa com CAS duplo (run + lead `*_sent_at`), retry/backoff, órfãos/zumbis, anti-ban, loop-guard; aba Execuções com KPIs + replay. Migration `20260703232151` (+ fix latente do `audit.log_change` p/ tabelas sem `id`). Guard CI `tests/automation-engine-eligibility.test.js` | Implementado 2026-07-04 (PRs #169–#172); pendente UAT: env vars da CF + `scheduler.sh uat` |
| ✅ **Observabilidade TOTAL** | Pós-incidente Z-API 2026-07-15/17 ("ausência de erro ≠ funcionando"): tela `/observabilidade` (3 abas: Monitor de filas, Geral, Saúde das automações), CF `monitor-health` v2 (18 checks automáticos 30min, paridade travada por guard, alerta WhatsApp+in-app+**E-MAIL** independente da Z-API), sinais novos (`calendar_watch_state`, `form_submissions.sheets_synced_at` CAS, `weekly_report_state`, `billing_last_tick_at`), **dead-man's switch** (`.github/workflows/deadman-monitor.yml` — vigia o vigia via anon key + policy restrita; ativa na main), **auto-instrumentação** (criar automação = nascer vigiada; `sla_horas` opcional). Supressão consciente via `monitor_checks_desativados`. Guards: `monitor-health/deadman/automacoes-saude/observabilidade-invariants` | Implementado 2026-07-20 (PRs #279–#286) |
| ✅ **Plataforma de Agents (UI)** | Tabela `agents` (capacidades: conversa/automacao/analise/chatbot_autonomo; prompt 10-4000; RLS ceo+head select, ceo write), CRUD em `/agents` ("Seus agents"), 4 integrações com fallback garantido: copiloto de conversa selecionável, análise sob demanda (CEO), `agent_id` em `ia_prompt`/`ia_condicao` (prompt inline continua OBRIGATÓRIO = fallback), agent por conversa no chatbot autônomo (**substitui SÓ a persona — critério de segurança global intocável**). Guard `tests/agents-invariants.test.js` | Implementado 2026-07-20 (PRs #283, #287) |
| ✅ **Fluxos — o "ManyChat próprio"** | `/fluxos`: motor canal-agnóstico (11 gatilhos × 12 tipos de bloco), builder de perguntas encadeadas, métricas derivadas de `fluxo_eventos` (append-only), sugestão/diagnóstico por IA, agents plugáveis. CFs `fluxo-engine` + `instagram-webhook`; entrada WhatsApp pelo `zapi-inbox`. **Métrica-rei = captura** (o ManyChat deles tinha 213 disparos e 0 capturas). WhatsApp ativo; Instagram atrás do App Review. Guards `tests/fluxo-engine-invariants.test.js` + `tests/instagram-webhook-invariants.test.js` | Implementado 2026-08-13 (PRs #326–#329) |
| ✅ **Chatbot de boas-vindas WhatsApp** | Aba Automações → Chatbot: bot PT/EN/ES até a Avaliação Estratégica, funil (entrou → perfil → clique → preencheu → aprovado), links wa.me por origem×idioma. Nasce DESLIGADO (2 travas próprias). Guard `tests/chatbot-boas-vindas-invariants.test.js` | Implementado 2026-12-11 (develop) |
| ✅ **Confirmação de presença da reunião** | Aba Automações → Chatbot: véspera/2º pedido/link 1h antes, "quer mesmo remarcar?", libera o horário no Calendar, avisos ao CEO, Follow-up 1 de quem não reagendou. Nasce DESLIGADA (2 travas próprias). Guard `tests/confirmacao-presenca-invariants.test.js` | Implementado 2026-12-19 (develop) |
| 🔜 **CAC Meta API** | Custo de Aquisição via Meta Marketing API | Planejado (ver `docs/IMPROVEMENTS.md`) |
| 🔜 **next/image** | Migrar `<img>` para `next/image` (Core Web Vitals) | Planejado |

---

## CRM — Resumo Técnico

### Tabelas do Banco (20 tabelas CRM + form_submissions)

| Tabela | Descrição | Linhas-chave |
|--------|-----------|-------------|
| `user_profiles` | Perfis e papéis (ceo/cto/head_sucesso/comercial; `cto` = mesmas permissões de `ceo`) | papel, ativo |
| `audit_logs` | Trail imutável (sem UPDATE/DELETE) | tabela, operacao, dados_anteriores/novos |
| `configuracoes_sistema` | Configurações CEO (17 chaves seed) | chave, valor (JSONB) |
| `responsaveis` | Responsáveis financeiros (dedup por whatsapp) | whatsapp UNIQUE, profissao |
| `enderecos` | Endereços (BR + internacional) | pais, cep, cidade, estado |
| `atletas` | Leads CRM com score automático (0-100) + qualificação Gemini separada | lead_score, lead_classificacao, form_submission_id |
| | ↳ Campos Gemini: `qualificado_gemini`, `classificacao_gemini`, `motivo_gemini` | |
| `deals` | Pipeline com 17 etapas (+ `custom_1..6`) + dados de reunião | etapa, next_action, data_proxima_acao, motivo_perda |
| | ↳ Campos reunião: `reuniao_agendada_at`, `reuniao_link`, `reuniao_data` | |
| | ↳ Próxima ação (T21): `next_action_etapa` (etapa em que a ação foi gravada), `next_action_manual_em` (CEO escreveu à mão) — mantidos pelo trigger `trg_deals_next_action_meta` | |
| `contratos_financeiros` | Contratos (1:1 com deal, UNIQUE(deal_id) **completa**) | plano (**NULL = aguardando plano**), valor_total, `valor_base_plano`, `sinal_abatido`, `plano_definido_at`, saldo_remanescente (GENERATED) |
| `parcelas` | Parcelas de pagamento | vencimento, status, metodo (pix/getnet/transferencia/boleto/cartao/dinheiro/outro), `parcelas_cartao`, `observacao` |
| `contrato_itens` | Condições negociadas por aluno (T18a): serviço (+), desconto (−), ajuste (±) | compõem o `valor_total`; escrita só pela RPC `fin_salvar_condicoes` |
| `contrato_eventos` | Histórico financeiro legível (append-only) | tipo, justificativa, autor — gravado pelas RPCs `fin_*` |
| `crm_experiencia` | Experiência pós-venda (1:1 com atleta) | temperatura (auto), ansiedade, satisfacao |
| `contatos_experiencia` | Timeline de contatos família | tipo, resumo, proximo_contato |
| `escolas` | Banco de **high schools** USA (40+ campos; tipo boarding/day/mista — nunca vocabulário de universidade) | `perfil` (opcional, preenchido por pessoa), temperatura_relacionamento; histórico real na view `escolas_historico_bausa` (as colunas `total_*`/`bolsa_media_obtida` são legado não alimentado) |
| `estrategia_escolas` | Match por par atleta-escola | match_score, resultado |
| `historico_contatos_escola` | Timeline contatos com escolas | tipo, resumo |
| `tarefas` | Tarefas com prioridade | prazo, prioridade, criada_automaticamente |
| `notificacoes` | Notificações in-app | severidade, lida, espelhada ao CEO; `dedupe_key` + UNIQUE(destinatario_id, dedupe_key) — aviso com chave aparece 1× para CEO/CTO |
| `documentos_atleta` | Checklist de documentos | status workflow (5 etapas) |
| `faq_artigos` | Base de conhecimento (10 seed) | categoria, acessos |
| `indicacoes` | Programa de indicação | recompensa_devida, recompensa_entregue |
| `fluxos` | Fluxos de conversa (`/fluxos`) | canal, gatilho, `ativo` (nasce FALSE), limite_hora, reentrada_horas |
| `fluxo_blocos` | Nós do fluxo (perguntas encadeadas) | tipo, conteudo (JSONB), proximo_id, ramos |
| `fluxo_contatos` | Contatos por canal (WhatsApp/IG) | externo_id, tags, campos |
| `fluxo_execucoes` | Uma por contato que entrou | status, bloco_atual_id, `lock_until` (CAS), UNIQUE(fluxo_id, contato_id, dedupe_key) |
| `fluxo_eventos` | Trilha append-only | **fonte única das métricas** — funil por bloco sai daqui |

> ⚠️ **DUAS travas independentes de envio nos Fluxos.** (1) `fluxos.ativo` — nasce
> `FALSE`, como as automações. (2) Gate global `fluxos_escopo` em
> `configuracoes_sistema`: `desligado` (padrão) → `lista` (só os IDs listados) →
> `global`. A leitura é **fail-closed**: erro ao ler o gate = `desligado`.
> Ligar o fluxo **não** basta; ligar o escopo **não** basta. Isso é de propósito —
> o CEO pediu explicitamente controle de "quando eu quiser, chat/grupo específico
> ou global". Nunca "simplifique" removendo uma das duas.

> 🤖 **Chatbot de boas-vindas do WhatsApp (2026-12-11)** — fluxo validado pelo CEO
> (idioma → perfil → card da Avaliação Estratégica → lembretes 24h/3 dias; textos
> PT/EN/ES em `functions/fluxo-engine/boas-vindas-textos.json`, cópia idêntica em
> `apps/crm/src/lib/chatbot-boas-vindas-textos.json` travada por teste). Mora no
> `fluxo-engine` (`boas-vindas.js`), roda ANTES dos fluxos genéricos e tem **duas
> travas próprias**, ambas nascem desligadas e são fail-closed: (1) a linha do bot
> em `fluxos` (`gatilho = 'boas_vindas'`) com `ativo`; (2) `chatbot_boas_vindas.modo`
> em `configuracoes_sistema` (`desligado` | `teste` = só `testadores` | `global`).
> Independe do `fluxos_escopo`. O CEO liga/desliga na aba **Automações → Chatbot**
> (a action mexe nas duas). Regras duras: quem já é lead (form em qualquer status,
> atleta, responsável — RPC `chatbot_buscar_lead`, só service_role) ou falou com a
> equipe em 30 dias **nunca entra**; a checagem de lead se repete **antes de cada
> mensagem**; uma conversa por contato (dedupe `boas_vindas`); equipe respondeu
> por fora = o bot sai. O `chatbot-autonomo` não responde quem está numa conversa
> aberta do bot. Guard: `tests/chatbot-boas-vindas-invariants.test.js`.
> **Opções clicáveis (2026-12-15):** chave `chatbot_boas_vindas.opcoes_clicaveis`
> (nasce `false`, só `true` liga) faz M1/M2/M9/M4 saírem como **lista de opções**
> da Z-API (`/send-option-list`, via `send-whatsapp` custom + `optionList`) —
> **enquete NÃO serve** (Z-API só envia enquete para grupo). O texto continua
> numerado; o toque chega como `listResponseMessage` e o `zapi-inbox` o vira o
> texto da opção. Z-API **recusou** a lista (4xx/`error`) → a mesma mensagem sai
> como texto (`rejeitado` em `interpretarRespostaZapi`; 5xx nunca troca de
> formato). Com a chave, o M4 sai em 2 mensagens (card + pergunta com lista); a
> pergunta é **melhor esforço** (falha depois do card não encerra nem reenvia o card).
> Toque repetido em "Agora não" depois do M7 = silêncio; depois do M5 = M7 + nutrição
> (antes virava M6 + alerta ao CEO). Métrica: `fluxo_eventos.detalhe.formato`
> (`lista`|`texto`|`desconhecido`). **Ligar a chave só depois do vai-pra-prod** das
> 3 CFs (zapi-inbox antigo grava o toque como `other` e o bot o ignora). Botões da Z-API são
> instáveis — se a lista quebrar numa atualização do WhatsApp, desligar a chave.
> Guard: `tests/chatbot-opcoes-clicaveis.test.js`.

> 📅 **Confirmação de presença da Reunião Estratégica (2026-12-19)** — quadro do
> chatbot (e34–e61) + decisões do CEO de 19/12. Mora no `fluxo-engine`
> (`confirmacao-presenca.js`, textos PT/EN/ES em `confirmacao-presenca-textos.json`,
> cópia idêntica em `apps/crm/src/lib/` travada por teste). O tick (5 min) cria UMA
> conversa por reunião (`dedupe_key = confirmacao:<deal>:<evento>@<horário>` — o mesmo
> evento arrastado para outro horário é outra reunião) a partir dos
> deals em `reuniao_marcada` nas próximas 26h. Véspera (24h antes): "1 Confirmo /
> 2 Preciso remarcar" → "1" confirma; "2" pergunta **"quer mesmo remarcar?"** antes
> de liberar → "2" manda o card da agenda (link curto por lead), **apaga o evento**
> na agenda do CEO (`calendar-webhook` `action=liberar`, só o evento do próprio
> deal, só futuro, `sendUpdates:'none'`) e avisa o CEO; sem novo agendamento em 48h
> sai o **Follow-up 1** (mesmo template do scheduler, respeita o toggle
> `followup_1`). 3h antes: 2º pedido só para quem não respondeu. 1h antes: link da
> reunião (premium `meet-strategy-*`; nunca o link do Calendar) + "Reunião sem
> confirmação" ao CEO. Agendou com < 24h → só o aviso de 1h. Envia **24/7**.
> **Duas travas próprias**, nascem desligadas, fail-closed: linha em `fluxos`
> (`gatilho = 'confirmacao_presenca'`) `ativo` + `confirmacao_presenca.modo`
> (`desligado` | `teste` = só `testadores` | `global`). Independe do `fluxos_escopo`.
> Só roda com `SUPABASE_SCHEMA=public` (mesmo `BOT_NESTE_AMBIENTE` do bot). Status
> no deal: `deals.reuniao_confirmacao` (pendente/confirmada/remarcada/sem_resposta)
> vale só para `reuniao_confirmacao_evento` (`<evento>@<horário>`, ou `inicio:<horário>`);
> o Engine mostra o selo na aba Reunião.
> Deal mudou de evento/etapa → a conversa antiga encerra calada. Novo agendamento de
> quem remarcou: o resync do `calendar-webhook` (CAS no evento antigo) consome o
> status e manda a "Reunião confirmada" de novo. Envio ambíguo (timeout, 5xx ≠ 503,
> Z-API falhou sem recusar) conta como enviado — nunca duplica. **Leitura da resposta
> fail-safe:** "1" e o "2" da certeza só valem com frase curta de vocabulário fechado e
> sem negação; na dúvida a mensagem fica com a equipe na caixa do WhatsApp. Resposta à
> pergunta que já mudou (2 mensagens seguidas) e reentrega da Z-API (mesmo id) não
> contam. Número com "+" mantém o DDI do lead (cura do 55 só para quem declarou BR,
> lista de DDDs igual à do `send-whatsapp`). Follow-up pendente expira 24h depois da
> hora. O `chatbot-autonomo` não responde o "1"/"2" de quem está numa confirmação
> aberta. Guard: `tests/confirmacao-presenca-invariants.test.js`.

> ⚠️ **Etapas e colunas do pipeline (T2/T10/T20/T21, migrations `*_status_deal_plano_escolhido`,
> `*_plano_escolhido_ordem_board_retrocesso`, `*_deals_next_action_meta`).**
> - Enum `status_deal` ganhou **`plano_escolhido`** (entre `sinal_pago` e `admission_process`).
>   Retrocesso = regra única `etapa_e_retrocesso` (SQL) ⇄ `lib/etapas-ordem.ts` (TS).
> - A coluna **"Plano escolhido"** do board é a etapa `plano_escolhido` desde a migration de dados
>   `*_plano_escolhido_coluna_board` (só pôde entrar DEPOIS do código acima em produção); antes era
>   um rótulo sobre `negociacao`, que voltou a ser pré-venda **oculta**. Nunca rotular `negociacao`
>   de novo como "Plano escolhido": o deal que já pagou o sinal volta a contar como pré-venda
>   ("Negociação parada", remarketing "proposta sem resposta", probabilidade de negociação).
> - **Comportamento por coluna** mora na chave **`etapas_deal_regras`** (upsert), NUNCA em
>   `etapas_deal_config` (o código antigo a regrava): `ganho` (só `custom_*`; conta como negócio
>   ganho em métricas/War Room/remarketing/chatbot), `pede_plano` (soltar o card abre
>   "Escolher plano"; Cancelar não move), `acao_padrao` (`{texto, dias}`). Leitura:
>   `getConfigEtapasDeal()` → `{ overrides, regras, probabilidade, lida }`; `lida === false` →
>   o financeiro NÃO move o deal; remarketing/automation-engine fail-closed; métricas fail-open.
> - Rótulo de etapa em qualquer mensagem: `getRotulosEtapas()` (server) / `labelEtapa(etapa, stageConfig)` (client).

> ⚠️ **Contrato financeiro (T5/T6/T9/T10/T11/T18, migrations `*_financeiro_contrato_flexivel` e `*_financeiro_rpcs`).**
> - **Escrita só pelas RPCs `fin_*`** (via `lib/actions/financeiro-contrato.ts` → `lib/financeiro/rpc.ts`).
>   Nunca UPDATE/INSERT direto em `contratos_financeiros`/`parcelas`/`contrato_itens`.
> - **Contrato "aguardando plano"** (T11): sinal registrado antes do plano = linha com `plano IS NULL`,
>   `valor_total = Σ sinais`, parcela de **entrada RECEBIDA** na data real (entra no caixa/DRE). NÃO é
>   "contratado" no resolver do valor (`lib/valor-deal.ts`); o card mostra "Sinal R$ X pago · total a
>   definir". Escolher o plano (T10) altera a MESMA linha. Prova de sinal = `sinal_pago_confirmado_por`,
>   nunca `sinal_pago_at` (o arraste preenche).
> - `entrada_paga` é recalculado pela RPC só quando TODAS as entradas estão recebidas; a etapa do deal
>   só AVANÇA para Sinal pago (`deveMoverParaSinalPago` + config mesclada) — quitar nunca move.
> - Refazer cronograma = soft delete só das abertas + ids novos (a régua não herda marcos); recebidas
>   nunca mudam. Valor fora da tabela / itens / sinal à parte exigem justificativa (Regra 3).
> - Preço de tabela = `configuracoes_sistema.planos` (fallback `PLANO_VALORES`); catálogo de serviços =
>   `servicos_adicionais` (editável em Configurações → Parâmetros). Custo interno por aluno =
>   `despesas.contrato_id` (já no DRE) → "Margem direta" no /financeiro.
> - Ticket médio, mix de planos e Top 5 ignoram contrato só com sinal (`.not("plano","is",null)`).

### Funções SQL Críticas

| Função | Propósito |
|--------|-----------|
| `calcular_lead_score(atleta_id)` | Score 0-100 com 7 critérios ponderados |
| `calcular_match_score(atleta_id, escola_id)` | Match 0-100 com filtros eliminatórios + scoring |
| `sugerir_escolas(atleta_id, limite)` | Top N escolas por score |
| `familias_em_alerta_inatividade()` | Famílias excedendo threshold por fase |
| `trg_experiencia_temperatura()` | Auto-calcula verde/amarelo/vermelho |
| `trg_deals_check_etapa()` | Detecta retrocesso (via `etapa_e_retrocesso`) + seta timestamps |
| `etapa_e_retrocesso(de, para, cfg)` | Regra ÚNICA de retrocesso (espelho TS: `lib/etapas-ordem.ts`, paridade travada por guard): as duas etapas visíveis com ordem → ordem do board; senão ordem fixa (`ordem_etapa_fixa`) nas duas |
| `trg_deals_next_action_meta()` | Aplica a ação padrão da coluna (`etapas_deal_regras.<etapa>.acao_padrao`) ao mudar de etapa — nunca sobre ação manual, nunca esvazia |
| `fin_*` (23 funções, migration `*_financeiro_rpcs`) | **Toda escrita de dinheiro** (criar contrato, registrar sinal, escolher plano/condições, baixa, estorno, editar parcela, quitar, descartar): lock + CAS (`fin_versao_contrato`) + soma ao centavo + autor + justificativa, na MESMA transação. REVOKE de anon/PUBLIC; helpers exigem CEO (`fin_exigir_ceo`) |
| `audit.log_change()` | Trigger genérico de auditoria (54 triggers). Desde `20261008170100` registra o usuário do JWT da própria requisição (fallback `auth.uid()`, só se existir em `auth.users`); service role/cron = NULL ("sistema") |

### Páginas CRM (14 rotas)

| Rota | Acesso | Componentes Principais |
|------|--------|----------------------|
| `/crm/war-room` | CEO | MetricCard, GoalProgressCard, AlertsPanel, WarRoomSectionCard |
| `/crm/relatorios` | CEO | Tabs (Comercial/Financeiro/Experiência/Escolas) |
| `/crm/leads` | CEO | LeadsTable, LeadStatusBadge, detail sheet |
| `/crm/pipeline` | CEO | KanbanBoard, KanbanColumn, DealCard, DealModal |
| `/crm/financeiro` | CEO | MetricCard, ContratoPanel |
| `/crm/escolas` | CEO | EscolasClient, SchoolCard, SchoolDetailSheet (edição por diff + Contatos) — escrita só CEO/CTO |
| `/crm/matching` | CEO | Tabelas de estratégia + grid de atletas |
| `/crm/experiencia` | CEO + Head | ExperienciaDashboard, FamiliaModal |
| `/crm/tarefas` | Todos | TarefasList |
| `/crm/faq` | CEO + Head | FaqSearch |
| `/crm/indicacoes` | CEO | IndicacoesList |
| `/crm/configuracoes` | CEO | ConfiguracoesForm (7 abas) |

### Fluxo Automatizado Lead → Pipeline

```
Lead preenche formulário → form_submissions INSERT (com UTM, referrer, session_id, device)
  → Cloud Functions processam:
    1. messenger-service → Email confirmação
    2. sync-elite-leads → Google Sheets (colunas A–BG incluindo tracking)
    3. qualify-lead → Gemini classifica (QUENTE/MORNO/FRIO)
       → Se QUENTE ou MORNO: AUTO-CRIA atleta + deal (etapa: lead)
       → Popula qualificado_gemini, classificacao_gemini, motivo_gemini
  → 22h depois: whatsapp-scheduler envia WhatsApp inicial (link /agendar)
  → Lead agenda reunião no Google Calendar:
    → calendar-webhook (push notification INSTANTÂNEA):
      - Detecta evento por email OU telefone (últimos 10 dígitos, qualquer DDI)
      - Envia WhatsApp confirmação ao lead (com link Meet + preview)
      - Envia WhatsApp notificação ao CEO (com dados + link Meet + preview)
      - Marca meeting_scheduled = true no Supabase
      - Move deal para reuniao_marcada no pipeline
      - Sincroniza Google Sheets
    → Fallback: process-followup-whatsapp (a cada hora):
      - Se sem reunião: envia follow-up 1 (48h) e follow-up 2 (7 dias)
  → CEO vê tudo no Pipeline (BAUSA Engine) e avança etapas
  → CEO analisa atribuição em Analytics → Atribuição (6 gráficos)
  → CEO gera links UTM em Analytics → Gerador UTM (10 presets)
```

### Tracking & Pixels (implementado 2026-04-10)

**GTM** (`GTM-5J87JXSR`) carrega automaticamente e gerencia:
- **GA4** (`G-3GP7EFN0P9`) — page views, eventos customizados, conversões
- **Meta Pixel** (`1521863919289394`) — PageView, Lead (form_submit), remarketing

**Eventos rastreados via dataLayer → GTM:**
- `form_start` — quando lead inicia o formulário
- `form_step_completed` — cada step (14 steps com nome)
- `form_submit` — formulário enviado com sucesso
- `form_error` — erro no envio
- `cta_click` — clique em CTA (hero/final/header) com source

**Atribuição capturada no form_submissions (11 colunas):**
- `utm_source`, `utm_medium`, `utm_campaign`, `utm_content`, `utm_term` — first-touch
- `referrer_url`, `landing_url` — de onde veio
- `session_id` (sessionStorage), `cta_source` — jornada
- `device_type` — mobile/tablet/desktop
- `form_started_at` — quando iniciou o form

**BAUSA Engine — Analytics:**
- `/analytics/atribuicao` — 6 gráficos (fonte, dispositivo, meio, CTA, campanha, taxa conversão)
- `/analytics/utm-builder` — gerador de links UTM com 10 presets

**Separação Lead Score vs Qualificação Gemini:**
- `qualificado_gemini` (boolean) — fixo, classificação da IA na entrada
- `lead_score` (0-100) — dinâmico, recalculado conforme dados são preenchidos
- `lead_classificacao` (hot/warm/cold) — derivado do lead_score pelo trigger

### Design System CRM

O CRM usa **light theme** com design tokens em `app/crm.css`:
- **Surfaces**: `--crm-bg` (#f3f5fa), `--crm-surface` (#ffffff)
- **Texto**: `--crm-text-primary` (#0c1527), `--crm-text-secondary` (#3b4a68), `--crm-text-tertiary` (#697b9a)
- **Brand**: BAU Blue (#476bc0), BAU Burgundy (#8e1824), BAU Gold (#9a7010)
- **Gradientes**: `--crm-gradient-brand` (burgundy → blue), `--crm-gradient-accent` (blue → dark blue)
- **Classes utilitárias**: `.crm-card`, `.crm-badge-*`, `.crm-btn-*`, `.crm-input`, `.crm-table`, `.crm-avatar-*`, `.crm-glass`

---

## Pendências Conhecidas (2026-04)

### ⚠️ Rearmar o alerta meta_frescor (pós-vai-pra-prod do meta_frescor v2)
O check `meta_frescor` está **suprimido** em `public.configuracoes_sistema.monitor_checks_desativados`
(2026-08-10 — o check antigo media idade do GASTO e alertava falso com campanhas pausadas).
O v2 (heartbeat `meta_sync_last_tick_at`) corrige o diagnóstico, mas **PRD só ganha o check novo
no vai-pra-prod**. Sequência OBRIGATÓRIA para rearmar (fora de ordem = alerta falso OU cobertura zero silenciosa):
1. Merge em develop (UAT) → 2. vai-pra-prod (main) → 3. rodar/aguardar o job `sync-meta-spend-job` (06h BRT)
→ 4. **confirmar o tick**: tela `/observabilidade` mostrando "Sync Meta vivo" (ou `valor` não-vazio em
`public.configuracoes_sistema` chave `meta_sync_last_tick_at`) → 5. SÓ ENTÃO remover `meta_frescor`
de `monitor_checks_desativados`. Remover antes do passo 4 = se o heartbeat não estiver gravando,
o check fica "pulado" para sempre (cobertura zero achando que armou).

### ⚠️ Régua de cobrança (billing-reminders) PAUSADA até limpar os contratos
Manter o job pausado até, nesta ordem e só com autorização do CEO: `scripts/sql/pendentes-ceo/financeiro/03`
(descarta o contrato de teste "Lucas Leo") → `02` (corrige a Amanda pelas RPCs) → `04` (prévia do que a régua
mandaria — tem de sair limpa). `01` (backfill de `entrada_paga`) só se o `02` não rodar. Os scripts terminam em
`ROLLBACK`; trocar por `COMMIT` só com "pode aplicar". Retomar a régua = decisão do CEO.

### Configuração manual (pós-código)
- [x] GitHub Environments `prd`/`uat` com **branch policy** (2026-05-18): `prd` só aceita deploy de `main`, `uat` só de `develop`. Decisão consciente: **sem required reviewers** (repo solo — gate manual atrapalha hotfix; controle de qualidade fica no CI + review de PR + UAT). Revisar se o time crescer (revisor ≠ autor).
- [ ] Adicionar secrets `WEBHOOK_SECRET_UAT` e `WEBHOOK_SECRET_DEV` no GitHub
- [ ] Configurar Vercel branch `develop` com `VITE_SUPABASE_SCHEMA=uat`
- [ ] Configurar 3 webhooks Supabase para schema `uat`
- [ ] Configurar env vars nas funções UAT após primeiro deploy
- [ ] `bash infra/scheduler.sh uat` — criar scheduler jobs de UAT

### Configuração externa CRM
- [ ] Criar user_profiles no Supabase para CEO e Head
- [ ] Configurar Z-API para WhatsApp (instância, token, client_token)
- [ ] Configurar Calendly webhook (se disponível)
- [ ] Submeter templates WhatsApp para aprovação Meta (1-4 semanas)

### Configuração externa CRM — Deploy pendente
- [ ] Deploy qualify-lead com auto-promoção (nova versão com autoPromoteToCRM)
- [ ] Deploy process-followup-whatsapp com atualização de deals

### API de Conversões do Meta (meta-capi) — Config pendente
- [ ] CEO: Gerenciador de Eventos → Pixel `1521863919289394` → Configurações → API de Conversões → **Gerar token**; aba **Testar eventos** → copiar o código de teste. Salvar em arquivo local (padrão `~/bausa-meta-creds.txt`), nunca no chat
- [ ] Env vars em `meta-capi-uat` (pós-1º deploy; o workflow só injeta `WEBHOOK_SECRET` + `SUPABASE_SCHEMA`): `SUPABASE_URL` + `SUPABASE_SERVICE_KEY` (copiar da `sync-meta-spend-uat`), `META_PIXEL_ID`, `META_CAPI_TOKEN`, `META_TEST_EVENT_CODE` → `bash infra/scheduler.sh uat` → conferir o evento na aba Testar eventos. Sem as `SUPABASE_*` a CF responde 500 — por isso o job só nasce junto com a config
- [ ] PRD: mesmas env vars em `meta-capi` **com** `META_TEST_EVENT_CODE` primeiro (valida com lead real) → remover o código de teste (`--remove-env-vars`) → `bash infra/scheduler.sh prd`
- [ ] Depois de ~1 semana de eventos: Conversão personalizada "Lead Qualificado BAU" (evento `LeadQualificado`) + checar nota de correspondência (≥ 6). Volume atual ~16 QUENTE/MORNO/semana (abaixo dos ~50 do aprendizado) — usar também como público semelhante
- [ ] Próximo nível (não feito): eventos `ReuniaoRealizada` e `ContratoAssinado`

### Conector do Claude (MCP do Engine) — Config pendente
O Engine expõe um servidor MCP remoto em `/api/mcp` (v2.4: 17 consultas só leitura, entre elas pipeline, fila de aprovação, caixas de WhatsApp e e-mail, cobrança, CAC e Fluxos; 4 preparos de ação; as ações em si só acontecem com clique humano na tela do Claude — `src/lib/mcp/capacidades.ts` é a lista oficial e alimenta o consentimento). **Automações e o chatbot de boas-vindas ficam FORA do conector (nem leitura) e os Fluxos são só visualização** — decisão do dono em 19/12/2026, travada pelo teste 9 do guard. **O conector só age quando chamado** (`/easy-…` ou "Easy Control"/"Engine" pelo nome — reclamação do dono em 30/12/2026: ligado, ele entrava em toda pergunta): `SO_QUANDO_CHAMADO` (`comum.ts`) abre a descrição de cada ferramenta e a mesma regra abre as instruções do servidor; é instrução ao modelo, o desligamento total é o interruptor do conector no chat ("+" → Connectors). Teste 10 do guard. O Claude autentica pelo **servidor OAuth 2.1 do próprio Supabase Auth** (registro dinâmico + PKCE): o token é do usuário do Engine, então o **RLS vale** como nas telas. Só **CEO/CTO ativos** passam; o consentimento (`/oauth/consent`) só aprova destino oficial do Claude (claude.ai/claude.com ou loopback do Claude Code) — com registro dinâmico qualquer app pode pedir, a allowlist barra phishing. Guard: `tests/mcp-engine-invariants.test.js`.
- [ ] Supabase (CEO): **Authentication → OAuth Server** → ligar o servidor OAuth 2.1 + **Allow Dynamic OAuth Apps** + Authorization path **`/oauth/consent`** (o Site URL já é o Engine em PRD). Hoje a descoberta responde `feature_disabled`
- [ ] Só funciona em PRD (o Site URL aponta para o Engine de produção) → depois do "vai pra prod"
- [ ] claude.ai → Configurações → **Conectores → Adicionar conector personalizado** → URL `https://bolsa-atleta-crm.vercel.app/api/mcp` → entrar com a conta do Engine → **Permitir acesso**. Claude Code: `claude mcp add --transport http bausa https://bolsa-atleta-crm.vercel.app/api/mcp`
- [ ] Revisar de tempos em tempos os apps registrados em Authentication → OAuth Apps (o registro dinâmico cria um por conexão)
- [ ] Recomendado: Authentication → Sessions → limitar a duração da sessão (o refresh token do conector não expira por padrão)
- **Defesa em profundidade:** o token do conector é um JWT do CEO e funcionaria direto no PostgREST. A migration `20261117193521` põe policy **RESTRICTIVE** em todas as tabelas com RLS de `public`: JWT com `client_id` não faz INSERT/UPDATE/DELETE (provado em Postgres local). **Tabela nova:** chamar `SELECT public.conector_somente_leitura_aplicar();` no fim da migration (o guard cobra). **Limites:** RPCs `SECURITY DEFINER` rodam como dono (não passam pelo RLS) e Storage não está coberto

### Conector de ENVIO do Claude (/easy-whatsapp e /easy-email) — Config pendente
Segundo servidor MCP, em `/api/mcp-envio`: **só envia** WhatsApp e e-mail quando a pessoa manda no chat, para lead ou qualquer contato informado (pedido do dono em 30/12/2026). Aqui o modelo dispara o envio — não há quadro; quem segura é o pedido de permissão do Claude (`destructiveHint`), a regra "só por comando" nas descrições, a chave `conector_claude_envio` em /automacoes e os limites do núcleo das ações. O servidor **não tem como provar** que a pessoa digitou `/easy-whatsapp`: isso é instrução ao modelo, por isso a recomendação é manter o pedido de permissão ligado. O conector principal (`/api/mcp`) continua sem ação visível ao modelo. Guard: `tests/mcp-envio-invariants.test.js`.
- **Tela de conversas (30/12/2026):** depois do `/easy-whatsapp` abre a tela do Easy Control com a conversa daquele número e o caminho Enviada → Recebeu → Leu → Respondeu (`acompanhar_conversa`, só a tela chama); `/easy-conversas` abre a lista clicável. "Respondeu" vem do espelho; "recebeu/leu" vêm dos avisos da Z-API em `whatsapp_status_entrega` — sem aviso a tela diz "sem aviso", nunca "não recebeu" (`src/lib/mcp/situacao-mensagem.ts`)
- [ ] **Z-API (precisa do OK do dono):** apontar o webhook "status da mensagem" para a mesma URL da `zapi-inbox-uat` (com o token). Sem isso `whatsapp_status_entrega` fica vazia e a tela só mostra se a pessoa respondeu. Passo em `docs/ATIVACAO.md`
- [ ] Só funciona em PRD (mesmo motivo do conector principal: Site URL do Supabase)
- [ ] claude.ai → Configurações → Conectores → Adicionar conector personalizado → `https://bolsa-atleta-crm.vercel.app/api/mcp-envio` → Permitir. Em permissões das ferramentas, deixar os 2 envios em "Precisa de aprovação"
- [ ] claude.ai → instalar o plugin `docs/claude-plugin/easy-control` (um ZIP só: menu `/easy-*` com 2 atalhos de envio + 6 de consulta, e os dois conectores no `.mcp.json`; passos no README dele). Precisa de "Code execution and file creation" ligado no claude.ai. O upload só aceita `name`/`description` e afins: campo do Claude Code como `disable-model-invocation` é recusado

### Transcrição do Meet (meeting-transcripts) — Config pendente
- [ ] Env vars da CF `meeting-transcripts` (por ambiente): `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, `SUPABASE_SCHEMA`, `SERVICE_ACCOUNT_EMAIL`, `SERVICE_ACCOUNT_PRIVATE_KEY`, `GOOGLE_CALENDAR_ID`, `GEMINI_API_KEY` (opcional — habilita o resumo)
- [ ] **Passo manual (Drive):** compartilhar a pasta **"Meet Recordings"** do Drive do CEO com o e-mail da service account (`SERVICE_ACCOUNT_EMAIL`) como **Leitor** — sem isso a CF loga `transcript_access_denied` e pula (não quebra o tick)
- [ ] Habilitar a **Drive API** no projeto GCP `elite-portal-forms` (a SA usa scope `drive.readonly` para exportar o Doc)
- [ ] `bash infra/scheduler.sh <env>` — cria/atualiza o job `meeting-transcripts-job{-uat|-dev}` (cron `15 */2 * * *`, deadline 300s)

### Backlog técnico
- [ ] Rate limiting no formulário (proteção anti-spam)
- [ ] Monitoramento Cloud Monitoring para erros críticos
- [ ] Testes automatizados (Vitest + Playwright)
- [ ] Geração de types Supabase (`supabase gen types`)
- [ ] Filtro por safra no Pipeline e War Room
- [ ] Régua de cobrança automática (D-3 a D+15)
- [ ] Merge de duplicados na UI
- [ ] Realtime subscriptions para Pipeline e Notificações

---

---

## Antes de Qualquer Tarefa do CRM, Leia:

| Documento | Conteúdo |
|---|---|
| [`docs/BUSINESS_RULES.md`](docs/BUSINESS_RULES.md) | 10 regras invioláveis, Lead Score, Motor de Match, temperatura CRM, pipeline, duplicados, cobrança |
| [`docs/SPEC.md`](docs/SPEC.md) | Especificação completa: campos, tipos, automações, fluxos por módulo |
| [`docs/DATA_MODEL.md`](docs/DATA_MODEL.md) | Schema implementado: 20 tabelas + campos Gemini/reunião, colunas, tipos, enums, triggers, RLS, funções SQL |
| [`docs/MODULES.md`](docs/MODULES.md) | 14 módulos implementados: rotas, componentes, server actions, permissões |
| [`docs/INTEGRATIONS.md`](docs/INTEGRATIONS.md) | Integrações externas: payloads, ações, fallbacks, templates WhatsApp |
| [`docs/ROADMAP.md`](docs/ROADMAP.md) | 7 fases implementadas em 2026-04-01 com status, dívida técnica e próximos passos |
| [`docs/CRM_ARCHITECTURE.md`](docs/CRM_ARCHITECTURE.md) | Arquitetura técnica: schema completo, ADRs, fluxos de dados, migrations, stack |

> ⚠️ Não implemente funcionalidades do CRM sem consultar `BUSINESS_RULES.md` e `SPEC.md`.

---

> Para contexto completo do produto, fluxos detalhados e histórico de decisões, consultar `CONTEXT.md`.
> Para guia de ambientes: `docs/ENVIRONMENTS.md`
> Para roadmap do CRM: `docs/ROADMAP.md`
