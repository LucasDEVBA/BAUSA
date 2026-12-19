-- ════════════════════════════════════════════════════════════════════════
-- Migration: confirmação de presença da Reunião Estratégica (WhatsApp)
-- Aplica em: public (o fluxo-engine e o Engine leem public em todo ambiente)
-- ════════════════════════════════════════════════════════════════════════
--
-- Contexto (CEO, quadro do chatbot de 18/12, elementos e34–e61): para evitar
-- faltas, a família recebe na véspera um pedido de confirmação (1 confirma,
-- 2 remarca), um 2º pedido 3h antes para quem não respondeu e o link 1h
-- antes. O CEO recebe "Reunião remarcada" e "Reunião sem confirmação".
-- Decisão do CEO (19/12): a resposta 2 pede uma confirmação antes de liberar
-- o horário, e os envios saem a qualquer hora (24/7).
--
-- DUAS travas próprias, ambas nascem DESLIGADAS (fail-closed no motor):
--   1. `fluxos.ativo` da linha do fluxo (gatilho = 'confirmacao_presenca') → FALSE.
--   2. `configuracoes_sistema.confirmacao_presenca.modo` → 'desligado'.
--      'teste'  = só reuniões cujo telefone está em `testadores`;
--      'global' = toda reunião marcada.
-- A UI (Automações → Chatbot) muda as duas juntas; o motor exige as duas.
--
-- Status no deal (o CEO vê no Engine): `reuniao_confirmacao` vale para a
-- reunião gravada em `reuniao_confirmacao_evento` (evento + horário). Remarcou
-- ou o evento foi arrastado → o status antigo deixa de valer (o Engine compara).
--
-- Gate por TABELA (information_schema), não por schema: uat/dev não têm
-- deals nem fluxos. Forward-only, idempotente.
-- ════════════════════════════════════════════════════════════════════════

DO $mig$
BEGIN
  -- ─── 1. gatilho 'confirmacao_presenca' no CHECK de public.fluxos ───────
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'fluxos'
  ) THEN
    ALTER TABLE public.fluxos DROP CONSTRAINT IF EXISTS fluxos_gatilho_check;
    ALTER TABLE public.fluxos
      ADD CONSTRAINT fluxos_gatilho_check CHECK (gatilho IN (
        'comentario_post', 'comentario_reels', 'novo_seguidor',
        'resposta_story', 'mencao_story', 'dm_palavra_chave',
        'dm_primeira_msg', 'link_ref', 'mensagem_palavra_chave',
        'manual', 'agendado', 'boas_vindas', 'confirmacao_presenca'));

    -- No máximo UMA linha viva deste fluxo (o motor lê "a" linha).
    CREATE UNIQUE INDEX IF NOT EXISTS uq_fluxos_confirmacao_presenca
      ON public.fluxos (gatilho)
      WHERE gatilho = 'confirmacao_presenca' AND deleted_at IS NULL;

    -- ─── 2. Linha do fluxo — nasce DESLIGADA ─────────────────────────────
    INSERT INTO public.fluxos (nome, descricao, canal, gatilho, gatilho_config, ativo, limite_hora, reentrada_horas)
    SELECT
      'Confirmação de presença (WhatsApp)',
      'Confirmação de presença da Reunião Estratégica: véspera, 2º pedido 3h antes, link 1h antes e avisos ao CEO. '
        || 'Controlado pela aba Automações → Chatbot (não pelo builder de /fluxos).',
      'whatsapp',
      'confirmacao_presenca',
      '{}'::jsonb,
      FALSE,
      60,
      0
    WHERE NOT EXISTS (
      SELECT 1 FROM public.fluxos WHERE gatilho = 'confirmacao_presenca' AND deleted_at IS NULL
    );
  END IF;

  -- ─── 3. Config da segunda trava — nasce DESLIGADA ─────────────────────
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'configuracoes_sistema'
  ) THEN
    INSERT INTO public.configuracoes_sistema (chave, valor, descricao) VALUES
      ('confirmacao_presenca',
       '{"modo":"desligado","testadores":[]}'::jsonb,
       'Confirmação de presença da Reunião Estratégica (WhatsApp). modo ∈ desligado|teste|global. '
         || 'desligado = nada é enviado (default). teste = só reuniões cujo telefone está em testadores. '
         || 'global = toda reunião marcada. Editado pela aba Automações → Chatbot, que também liga/desliga fluxos.ativo.')
    ON CONFLICT (chave) DO NOTHING;
  END IF;

  -- ─── 4. Status da confirmação no deal ─────────────────────────────────
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'deals'
  ) THEN
    ALTER TABLE public.deals ADD COLUMN IF NOT EXISTS reuniao_confirmacao TEXT;
    ALTER TABLE public.deals ADD COLUMN IF NOT EXISTS reuniao_confirmacao_em TIMESTAMPTZ;
    ALTER TABLE public.deals ADD COLUMN IF NOT EXISTS reuniao_confirmacao_evento TEXT;

    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = 'public.deals'::regclass AND conname = 'deals_reuniao_confirmacao_check'
    ) THEN
      ALTER TABLE public.deals
        ADD CONSTRAINT deals_reuniao_confirmacao_check CHECK (
          reuniao_confirmacao IS NULL
          OR reuniao_confirmacao IN ('pendente', 'confirmada', 'remarcada', 'sem_resposta'));
    END IF;

    -- COMMENT ON só aceita texto literal (concatenação com || é erro de sintaxe).
    COMMENT ON COLUMN public.deals.reuniao_confirmacao IS
      'Confirmação de presença da reunião (fluxo-engine): pendente | confirmada | remarcada | sem_resposta. Vale só para a reunião em reuniao_confirmacao_evento.';
    COMMENT ON COLUMN public.deals.reuniao_confirmacao_evento IS
      'Reunião a que o status de confirmação se refere: <google_calendar_event_id>@<início ISO>, ou inicio:<início ISO> quando não há id.';
  END IF;
END
$mig$;
