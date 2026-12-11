-- ════════════════════════════════════════════════════════════════════════
-- Migration: chatbot de boas-vindas do WhatsApp (aba Automações → Chatbot)
-- Aplica em: public (o fluxo-engine e o Engine leem public em todo ambiente)
-- ════════════════════════════════════════════════════════════════════════
--
-- Contexto (CEO, 11/12/2026): "pode implementar, mas deixar momentaneamente
-- desligado, com a opção de eu mesmo ativar". O fluxo é o validado no quadro
-- "Fluxo WhatsApp — Boas-vindas": quem chega pelo WhatsApp e ainda não é lead
-- recebe idioma → perfil → card da Avaliação Estratégica → lembretes.
--
-- DUAS travas próprias, ambas nascem DESLIGADAS (fail-closed no motor):
--   1. `fluxos.ativo` da linha do bot (gatilho = 'boas_vindas') → FALSE.
--   2. `configuracoes_sistema.chatbot_boas_vindas.modo` → 'desligado'.
--      'teste'  = só os números de `testadores` conversam com o bot;
--      'global' = todo contato elegível.
-- A UI (aba Chatbot) muda as duas juntas; o motor exige as duas.
-- São independentes do gate genérico `fluxos_escopo` (que segue valendo para
-- os fluxos montados em /fluxos).
--
-- `chatbot_buscar_lead(p_tail)`: a regra dura do bot é "quem já é lead nunca
-- entra, e quem vira lead no meio sai na hora". O telefone é gravado com
-- máscaras diferentes em cada tabela; comparar só os dígitos (8 finais — DDI
-- e 9º dígito variam) exige função no banco. Inclui linhas soft-deletadas de
-- propósito: na dúvida, o bot NÃO fala com a pessoa.
--
-- Forward-only, idempotente.
-- ════════════════════════════════════════════════════════════════════════

-- ─── 1. gatilho 'boas_vindas' no CHECK de public.fluxos ──────────────────
-- O CHECK nasceu inline (nome gerado pelo Postgres). Procura pelo conteúdo
-- em vez de confiar no nome.
DO $chk$
DECLARE
  c RECORD;
BEGIN
  FOR c IN
    SELECT con.conname
    FROM pg_constraint con
    WHERE con.conrelid = 'public.fluxos'::regclass
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) ILIKE '%gatilho%'
  LOOP
    EXECUTE format('ALTER TABLE public.fluxos DROP CONSTRAINT %I', c.conname);
  END LOOP;
END
$chk$;

ALTER TABLE public.fluxos
  ADD CONSTRAINT fluxos_gatilho_check CHECK (gatilho IN (
    'comentario_post', 'comentario_reels', 'novo_seguidor',
    'resposta_story', 'mencao_story', 'dm_palavra_chave',
    'dm_primeira_msg', 'link_ref', 'mensagem_palavra_chave',
    'manual', 'agendado', 'boas_vindas'));

-- No máximo UM bot de boas-vindas vivo (o motor lê "a" linha do bot).
CREATE UNIQUE INDEX IF NOT EXISTS uq_fluxos_boas_vindas
  ON public.fluxos (gatilho)
  WHERE gatilho = 'boas_vindas' AND deleted_at IS NULL;

-- ─── 2. Linha do bot — nasce DESLIGADA ───────────────────────────────────
INSERT INTO public.fluxos (nome, descricao, canal, gatilho, gatilho_config, ativo, limite_hora, reentrada_horas)
SELECT
  'Chatbot de boas-vindas (WhatsApp)',
  'Bot de boas-vindas do WhatsApp: idioma → perfil → Avaliação Estratégica → lembretes de 24h e 3 dias. '
    || 'Controlado pela aba Automações → Chatbot (não pelo builder de /fluxos).',
  'whatsapp',
  'boas_vindas',
  '{}'::jsonb,
  FALSE,
  60,
  0
WHERE NOT EXISTS (
  SELECT 1 FROM public.fluxos WHERE gatilho = 'boas_vindas' AND deleted_at IS NULL
);

-- ─── 3. Config da segunda trava — nasce DESLIGADA ────────────────────────
INSERT INTO public.configuracoes_sistema (chave, valor, descricao) VALUES
  ('chatbot_boas_vindas',
   '{"modo":"desligado","testadores":[],"teste_acelerado":true}'::jsonb,
   'Chatbot de boas-vindas do WhatsApp. modo ∈ desligado|teste|global. desligado = o bot não fala com ninguém (default). '
     || 'teste = só os números em testadores (com os prazos acelerados se teste_acelerado). global = todo contato elegível. '
     || 'Editado pela aba Automações → Chatbot, que também liga/desliga fluxos.ativo do bot.')
ON CONFLICT (chave) DO NOTHING;

-- ─── 4. "Esse número já é lead/família?" ─────────────────────────────────
CREATE OR REPLACE FUNCTION public.chatbot_buscar_lead(p_tail TEXT)
RETURNS TABLE (origem TEXT, form_submission_id UUID)
LANGUAGE plpgsql
STABLE
SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF p_tail IS NULL OR p_tail !~ '^[0-9]{8}$' THEN
    RAISE EXCEPTION 'p_tail deve ter exatamente 8 dígitos';
  END IF;

  RETURN QUERY
  SELECT 'formulario'::TEXT, fs.id
  FROM public.form_submissions fs
  WHERE regexp_replace(COALESCE(fs.guardian_whatsapp, ''), '\D', '', 'g') LIKE '%' || p_tail
     OR regexp_replace(COALESCE(fs.guardian_whatsapp_2, ''), '\D', '', 'g') LIKE '%' || p_tail
     OR regexp_replace(COALESCE(fs.athlete_whatsapp, ''), '\D', '', 'g') LIKE '%' || p_tail
  ORDER BY fs.submitted_at DESC NULLS LAST
  LIMIT 1;
  IF FOUND THEN RETURN; END IF;

  RETURN QUERY
  SELECT 'atleta'::TEXT, a.form_submission_id
  FROM public.atletas a
  WHERE regexp_replace(COALESCE(a.whatsapp, ''), '\D', '', 'g') LIKE '%' || p_tail
  LIMIT 1;
  IF FOUND THEN RETURN; END IF;

  RETURN QUERY
  SELECT 'responsavel'::TEXT, NULL::UUID
  FROM public.responsaveis r
  WHERE regexp_replace(COALESCE(r.whatsapp, ''), '\D', '', 'g') LIKE '%' || p_tail
     OR regexp_replace(COALESCE(r.telefone_alternativo, ''), '\D', '', 'g') LIKE '%' || p_tail
  LIMIT 1;
END
$fn$;

COMMENT ON FUNCTION public.chatbot_buscar_lead(TEXT) IS
  'Chatbot de boas-vindas: devolve 1 linha se o número (8 dígitos finais) já é lead (form_submissions — 1º e 2º responsável e atleta, qualquer status, inclusive excluído), atleta ou responsável (WhatsApp ou telefone alternativo). Só service_role.';

-- Diz se um telefone é cliente/lead: não pode ficar aberto ao anon/authenticated.
REVOKE ALL ON FUNCTION public.chatbot_buscar_lead(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.chatbot_buscar_lead(TEXT) TO service_role;
