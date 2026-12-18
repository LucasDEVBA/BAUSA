-- ════════════════════════════════════════════════════════════════════════
-- Migration: registro das AÇÕES do conector do Claude (telas do Engine no Claude)
-- Aplica em: public (o Engine lê e grava public em todo ambiente — o schema
--   uat só tem form_submissions; ver docs/ENVIRONMENTS.md)
-- ════════════════════════════════════════════════════════════════════════
--
-- Contexto (CEO, 17/12/2026): o conector do Claude (/api/mcp) ganha telas
-- interativas (MCP Apps) com botões de ação — aprovar/reprovar lead, mover
-- deal, criar tarefa e mandar WhatsApp/e-mail para UM lead por vez.
-- Os botões chamam ferramentas que SÓ a tela pode chamar (o modelo não as vê);
-- quem clica é sempre o humano.
--
-- Esta tabela é a trilha + trava de cada clique:
--   • UNIQUE(usuario_id, idempotencia) — duplo clique / reenvio da mesma
--     requisição NÃO executa duas vezes (CAS no INSERT);
--   • limite por hora e anti-duplicata (mesma mensagem ao mesmo lead em
--     poucos minutos) são contados aqui antes de executar;
--   • status executando → ok | erro, com o erro curto para diagnóstico.
-- Escrita SÓ pelo servidor (service_role). Leitura: CEO/CTO.
-- O próprio registro é a trilha de auditoria (sem audit.log_change: o
-- service_role gravaria user_id nulo — o usuario_id já está na linha).
--
-- Tabela nova com RLS → recebe a trava de escrita do token do conector
-- (guard tests/mcp-engine-invariants.test.js, migration 20261117193521) —
-- SÓ nesta tabela, com as mesmas policies que conector_somente_leitura_aplicar()
-- cria: reaplicar em TODAS as tabelas de public pegaria lock exclusivo em
-- todas durante o deploy (fila de locks com CFs/Engine rodando), sem ganho.
--
-- Forward-only, idempotente. Não altera nenhuma tabela existente.
-- ════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.mcp_acoes (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id     UUID NOT NULL REFERENCES auth.users(id),
  client_id      TEXT NOT NULL CHECK (char_length(client_id) BETWEEN 1 AND 200),
  acao           TEXT NOT NULL CHECK (acao IN (
                   'enviar_whatsapp',
                   'enviar_email',
                   'aprovar_lead',
                   'aprovar_lead_sem_mensagem',
                   'reprovar_lead',
                   'mover_deal',
                   'criar_tarefa')),
  alvo_id        UUID,
  idempotencia   UUID NOT NULL,
  payload_hash   TEXT NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  status         TEXT NOT NULL DEFAULT 'executando' CHECK (status IN ('executando', 'ok', 'erro')),
  erro           TEXT CHECK (erro IS NULL OR char_length(erro) <= 500),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finalizado_em  TIMESTAMPTZ,
  CONSTRAINT uq_mcp_acoes_idempotencia UNIQUE (usuario_id, idempotencia)
);

COMMENT ON TABLE public.mcp_acoes IS
  'Ações executadas pelas telas do conector do Claude (/api/mcp): 1 linha por clique. '
  'UNIQUE(usuario_id, idempotencia) impede execução dupla; limite/hora e anti-duplicata contam aqui. '
  'Escrita só service_role; leitura CEO/CTO.';

-- Limite por hora (usuario + janela) e anti-duplicata (alvo + janela curta).
CREATE INDEX IF NOT EXISTS idx_mcp_acoes_usuario_recentes
  ON public.mcp_acoes (usuario_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mcp_acoes_alvo_recentes
  ON public.mcp_acoes (alvo_id, created_at DESC)
  WHERE alvo_id IS NOT NULL;

ALTER TABLE public.mcp_acoes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS mcp_acoes_select_ceo ON public.mcp_acoes;
CREATE POLICY mcp_acoes_select_ceo ON public.mcp_acoes
  FOR SELECT TO authenticated
  USING (public.get_user_papel() = 'ceo');

-- Nenhuma policy de escrita para authenticated: só o service_role grava.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.mcp_acoes FROM anon, authenticated;

-- Trava de escrita do token do conector (client_id no JWT) — só nesta tabela.
DROP POLICY IF EXISTS conector_somente_leitura_ins ON public.mcp_acoes;
DROP POLICY IF EXISTS conector_somente_leitura_upd ON public.mcp_acoes;
DROP POLICY IF EXISTS conector_somente_leitura_del ON public.mcp_acoes;
CREATE POLICY conector_somente_leitura_ins ON public.mcp_acoes AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK ((auth.jwt() ->> 'client_id') IS NULL);
CREATE POLICY conector_somente_leitura_upd ON public.mcp_acoes AS RESTRICTIVE FOR UPDATE TO authenticated
  USING ((auth.jwt() ->> 'client_id') IS NULL) WITH CHECK ((auth.jwt() ->> 'client_id') IS NULL);
CREATE POLICY conector_somente_leitura_del ON public.mcp_acoes AS RESTRICTIVE FOR DELETE TO authenticated
  USING ((auth.jwt() ->> 'client_id') IS NULL);
