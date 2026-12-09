-- ════════════════════════════════════════════════════════════
-- Migration: re-envio da mensagem inicial — LOTE 2 de 2 (10 famílias)
--            afetadas pela queda da Z-API (assinatura vencida 13/11 → 08/12/2026)
-- Aplica em: public (dado de PRD; leads só existem em public)
-- Envia mensagem? SIM — o whatsapp-scheduler envia no tick horário seguinte.
-- SÓ MERGEAR COM AUTORIZAÇÃO EXPLÍCITA DO CEO, e só depois que o lote 1
-- (20261209004100) já tiver saído — 2 lotes no mesmo tick estouram o
-- timeout de 900s do whatsapp-scheduler.
-- ════════════════════════════════════════════════════════════
--
-- Contexto completo em 20261209004100_reenvio_zapi_lote1.sql.
--
-- Lote 2 = os 10 MORNO restantes. Prazo: antes de 12/12 13h BRT — Gabriel
-- Rocha, Matheus Andrade e Celso têm o follow-up de 7 dias marcado para essa
-- hora e o receberiam sem nunca ter recebido a inicial.
--
-- Gabriel Rocha Alves Toledo já tem reativacao_em (lead antigo re-aprovado):
-- recebe o template 'reactivation' em vez do 'initial' — é o certo para quem
-- já teve contato antes. reativacao_em é preservado de propósito.
--
-- Idempotente pela janela de whatsapp_sent_at (ver lote 1).

DO $$
DECLARE n integer;
BEGIN
  IF to_regclass('public.form_submissions') IS NULL THEN
    RAISE NOTICE 'reenvio zapi lote 2: sem form_submissions — pulado';
    RETURN;
  END IF;

  UPDATE public.form_submissions
  SET whatsapp_sent_at   = NULL,
      followup_1_sent_at = NULL,
      followup_2_sent_at = NULL
  WHERE id IN (
      'fb98d5c3-4f1b-474e-a867-6ba263de6a67',  -- Celso (MORNO)
      'e19aa1db-1e52-4f65-9fe5-506c7ed0af08',  -- Felipe Lima Mendes (MORNO)
      '938849b0-add9-4301-8f82-c8dc47f50ec0',  -- Gabriel Rocha Alves Toledo (MORNO; template reactivation)
      '18b2adef-c5d9-4a0b-afc5-3fee12972c04',  -- Gustavo Marins Klein (MORNO)
      '2a5d28d0-4470-4681-ab7c-fc8bf52799bf',  -- Isabela Dantas de Magalhães (MORNO)
      'c06fea34-518a-4ce0-977a-dde10507c110',  -- Lucas Miranda Figueiredo (MORNO)
      'e67be26f-fdce-4029-b7e3-a9ce160efab7',  -- Livia Aguilar Bonaccorsi (MORNO)
      'da164590-49f1-42aa-8c90-e018dae6180d',  -- Matheus Andrade (MORNO)
      'a27cb65b-a040-494d-8528-66bc05e03d1b',  -- Raul Lopes Maurano (MORNO)
      'e05558ec-2497-40d8-8272-75e8ff43cb4a'   -- Tiago Vieira Penchel (MORNO)
    )
    AND qualification_classification IN ('QUENTE', 'MORNO')
    AND aprovacao_status = 'aprovado'
    AND deleted_at IS NULL
    AND meeting_scheduled IS NOT TRUE
    AND whatsapp_sent_at >= '2026-11-13T22:00:00Z'
    AND whatsapp_sent_at <  '2026-12-08T23:00:00Z';

  GET DIAGNOSTICS n = ROW_COUNT;
  RAISE NOTICE 'reenvio zapi lote 2: % lead(s) re-armados p/ a inicial (esperado 10)', n;
END $$;
