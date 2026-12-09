-- ════════════════════════════════════════════════════════════
-- Migration: re-envio da mensagem inicial — LOTE 1 de 2 (10 famílias)
--            afetadas pela queda da Z-API (assinatura vencida 13/11 → 08/12/2026)
-- Aplica em: public (dado de PRD; leads só existem em public)
-- Envia mensagem? SIM — o whatsapp-scheduler envia no tick horário seguinte.
-- SÓ MERGEAR COM AUTORIZAÇÃO EXPLÍCITA DO CEO ("pode enviar").
-- ════════════════════════════════════════════════════════════
--
-- Contexto: de 13/11 ~17h BRT a 08/12 ~20h20 BRT a Z-API recusou todo
-- envio, mas os schedulers marcaram whatsapp_sent_at / followup_*_sent_at
-- mesmo assim (falha também marca, p/ não entrar em loop). Cruzando cada
-- marca com o espelho de entrega (whatsapp_mensagens from_me, por
-- destinatário), NENHUM envio desse período chegou. 20 famílias aprovadas
-- nunca receberam a inicial.
--
-- Re-arma o ciclo: whatsapp_sent_at/followup_1/followup_2 = NULL devolve o
-- lead ao Bucket A do whatsapp-scheduler (mesma máquina, CAS, anti-ban 45-60s,
-- gate humano), que envia o template 'initial' (link de agendamento
-- personalizado por lead). Depois, FU1 48h / FU2 7d normais.
--
-- Por que 2 lotes de 10: o Bucket A pega até 20 leads por tick e espera
-- 45-60s entre eles; com 20 o tick passa do timeout de 900s da CF e o lead em
-- voo no corte ficaria marcado sem envio. 10 leads ≈ 9-10 min.
--
-- Lote 1 = os 8 QUENTE + 2 MORNO que escreveram pedindo informação durante a
-- queda (Miguel em 22/11, Lionel em 22 e 28/11) e não tiveram resposta do
-- sistema.
--
-- Fica de fora quem marcar reunião até o merge (meeting_scheduled) e quem
-- deixar de estar aprovado. Idempotente: a janela usa whatsapp_sent_at, que
-- fica NULL após o 1º run e depois ganha a data do novo envio (fora da janela).

DO $$
DECLARE n integer;
BEGIN
  IF to_regclass('public.form_submissions') IS NULL THEN
    RAISE NOTICE 'reenvio zapi lote 1: sem form_submissions — pulado';
    RETURN;
  END IF;

  UPDATE public.form_submissions
  SET whatsapp_sent_at   = NULL,
      followup_1_sent_at = NULL,
      followup_2_sent_at = NULL
  WHERE id IN (
      '4ce82464-ff2c-4305-80c7-9aefc807932b',  -- Carlos Henrique de Carvalho Barros (QUENTE)
      '05bf5ee3-ae38-4d72-b0b1-f14d9ae9e503',  -- Clara Cordeiro Viana de Souza (QUENTE)
      'ac802973-d9f2-4d70-9369-19781650e4cf',  -- Emanuel da Silva Campos (QUENTE)
      '20050cad-f803-4917-9b71-e186ce6c3a0f',  -- Enzo Pereira Assis (QUENTE)
      'af45f962-03ff-4f8e-9df9-6dd0fc23ce0d',  -- Felisberto Caluvita (QUENTE; cadastro c/ responsável em nº próprio)
      'b195b8f8-0bd5-4f3f-a544-9f08460dba6c',  -- Felype Morais (QUENTE)
      '72cf7ce0-1fd8-41f6-822b-092d16f2ec74',  -- João Gabriel Rebelo Diogo (QUENTE; cadastro c/ nº próprio do atleta)
      '2c56179d-3300-4418-aa8f-7add9067ed9c',  -- Ricco Brotas Zouain (QUENTE)
      '91bedc94-0d17-43cb-b093-99d60debab33',  -- Miguel (MORNO; responsável pediu informação em 22/11)
      'f1fe5ff6-ab59-45ff-8344-396abc8a2c48'   -- Lionel Peralta Figueiredo (MORNO; pediu informação em 22/11)
    )
    AND qualification_classification IN ('QUENTE', 'MORNO')
    AND aprovacao_status = 'aprovado'
    AND deleted_at IS NULL
    AND meeting_scheduled IS NOT TRUE
    AND whatsapp_sent_at >= '2026-11-13T22:00:00Z'
    AND whatsapp_sent_at <  '2026-12-08T23:00:00Z';

  GET DIAGNOSTICS n = ROW_COUNT;
  RAISE NOTICE 'reenvio zapi lote 1: % lead(s) re-armados p/ a inicial (esperado 10)', n;
END $$;
