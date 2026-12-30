-- ════════════════════════════════════════════════════════════════════════
-- Migration: whatsapp_status_entrega — "recebeu" e "leu" de cada mensagem
-- Aplica em: public (a CF zapi-inbox grava e o Engine lê public em todo
--   ambiente: a instância da Z-API é única, o stream é dado de produção)
-- ════════════════════════════════════════════════════════════════════════
--
-- Contexto (pedido do dono, 30/12/2026): ver no Claude se o lead recebeu, leu
--   e respondeu. "Respondeu" sai do espelho (whatsapp_mensagens); "recebeu" e
--   "leu" vêm dos avisos MessageStatusCallback da Z-API, que a zapi-inbox
--   recebia e descartava.
--
-- Por que tabela à parte, e não colunas no espelho:
--   • whatsapp_mensagens é append-only e segue intacta (quem lê não muda);
--   • o aviso pode chegar ANTES da própria mensagem (mídia é re-hospedada
--     antes do INSERT): um UPDATE no espelho perderia o aviso em silêncio.
--   Sem FK pelo mesmo motivo. Só o id da mensagem: nenhum telefone ou texto.
--
-- Vale do momento em que o webhook de status for ligado na Z-API em diante;
-- `created_at` da 1ª linha diz desde quando há avisos.
-- Forward-only, idempotente.
-- ════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.whatsapp_status_entrega (
  message_id   TEXT PRIMARY KEY CHECK (char_length(message_id) BETWEEN 1 AND 200),
  entregue_em  TIMESTAMPTZ NOT NULL,
  lida_em      TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE public.whatsapp_status_entrega IS
  'Avisos de entrega e leitura das mensagens de WhatsApp (Z-API MessageStatusCallback, via CF zapi-inbox). Casa com whatsapp_mensagens por message_id. Escrita só pela RPC whatsapp_status_registrar (service_role); leitura só CEO/CTO.';

-- "Desde quando há avisos" = 1ª linha por created_at.
CREATE INDEX IF NOT EXISTS idx_whatsapp_status_entrega_created
  ON public.whatsapp_status_entrega (created_at);

ALTER TABLE public.whatsapp_status_entrega ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS whatsapp_status_entrega_select ON public.whatsapp_status_entrega;
CREATE POLICY whatsapp_status_entrega_select ON public.whatsapp_status_entrega
  FOR SELECT TO authenticated
  USING (public.get_user_papel() = 'ceo');

DROP POLICY IF EXISTS whatsapp_status_entrega_service ON public.whatsapp_status_entrega;
CREATE POLICY whatsapp_status_entrega_service ON public.whatsapp_status_entrega
  FOR ALL TO service_role USING (true) WITH CHECK (true);

REVOKE ALL ON public.whatsapp_status_entrega FROM anon, authenticated;
GRANT SELECT ON public.whatsapp_status_entrega TO authenticated;
GRANT ALL ON public.whatsapp_status_entrega TO service_role;

-- Trava de escrita do token do conector do Claude (client_id no JWT).
DROP POLICY IF EXISTS conector_somente_leitura_ins ON public.whatsapp_status_entrega;
DROP POLICY IF EXISTS conector_somente_leitura_upd ON public.whatsapp_status_entrega;
DROP POLICY IF EXISTS conector_somente_leitura_del ON public.whatsapp_status_entrega;
CREATE POLICY conector_somente_leitura_ins ON public.whatsapp_status_entrega AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK ((auth.jwt() ->> 'client_id') IS NULL);
CREATE POLICY conector_somente_leitura_upd ON public.whatsapp_status_entrega AS RESTRICTIVE FOR UPDATE TO authenticated
  USING ((auth.jwt() ->> 'client_id') IS NULL) WITH CHECK ((auth.jwt() ->> 'client_id') IS NULL);
CREATE POLICY conector_somente_leitura_del ON public.whatsapp_status_entrega AS RESTRICTIVE FOR DELETE TO authenticated
  USING ((auth.jwt() ->> 'client_id') IS NULL);

-- Grava um aviso. Fora de ordem ou repetido não regride: LEAST guarda o
-- primeiro horário (e ignora NULL), e "lida" já implica "entregue".
CREATE OR REPLACE FUNCTION public.whatsapp_status_registrar(p_ids text[], p_status text, p_em timestamptz)
RETURNS integer
LANGUAGE sql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  WITH gravadas AS (
    INSERT INTO public.whatsapp_status_entrega AS s (message_id, entregue_em, lida_em)
    SELECT DISTINCT i, COALESCE(p_em, NOW()), CASE WHEN p_status = 'lida' THEN COALESCE(p_em, NOW()) END
      FROM unnest(p_ids) AS i
     WHERE p_status IN ('entregue', 'lida')
       AND char_length(i) BETWEEN 1 AND 200
     ORDER BY 1  -- ordem fixa: dois avisos simultâneos com os mesmos ids não se travam
    ON CONFLICT (message_id) DO UPDATE SET
      entregue_em = LEAST(s.entregue_em, EXCLUDED.entregue_em),
      lida_em     = LEAST(s.lida_em, EXCLUDED.lida_em),
      updated_at  = NOW()
    RETURNING 1
  )
  SELECT count(*)::integer FROM gravadas;
$$;

REVOKE ALL ON FUNCTION public.whatsapp_status_registrar(text[], text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_status_registrar(text[], text, timestamptz) TO service_role;
