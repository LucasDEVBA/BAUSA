-- ════════════════════════════════════════════════════════════
-- Migration: fecha a sequência de 2 cadastros DUPLICADOS afetados pela
--            queda da Z-API (assinatura vencida 13/11 → 08/12/2026)
-- Aplica em: public (dado de PRD; leads só existem em public)
-- Envia mensagem? NÃO — só encerra o follow-up 2 pendente.
-- ════════════════════════════════════════════════════════════
--
-- Contexto: de 13/11 ~17h BRT a 08/12 ~20h20 BRT a Z-API recusou todo
-- envio ("you must subscribe to this instance again"), mas os schedulers
-- marcaram *_sent_at mesmo assim. O re-envio da inicial sai pelas
-- migrations de lote (20261209004100 / 20261209004200), que re-armam UM
-- cadastro por família.
--
-- Estas 2 famílias têm 2 cadastros cada. Re-armamos o cadastro com números
-- distintos de atleta e responsável (alcança os dois) e FECHAMOS aqui o que
-- repete o mesmo número — senão o follow-up de 7 dias dele dispararia para a
-- família sem ela nunca ter recebido a inicial (o 1º, Joao Gabriel, sairia
-- ~07h BRT de 09/12).
--
-- followup_2_sent_at recebe o valor (antigo) de followup_1_sent_at, e não
-- NOW(): é só o marcador de "sequência encerrada", e um valor recente cairia
-- na janela de 6h do check envios_sem_espelho do monitor-health (alerta
-- falso de envio sem entrega).
--
-- Idempotente: depois do 1º run followup_2_sent_at deixa de ser NULL.

DO $$
DECLARE n integer;
BEGIN
  IF to_regclass('public.form_submissions') IS NULL THEN
    RAISE NOTICE 'reenvio zapi duplicados: sem form_submissions — pulado';
    RETURN;
  END IF;

  UPDATE public.form_submissions
  SET followup_2_sent_at = followup_1_sent_at
  WHERE id IN (
      '1546d65d-24a4-4c67-8bd1-a0e22dc405e7',  -- Felisberto Caluvita (2º cadastro; re-arma af45f962)
      'f90d5d4d-705c-4c64-95c0-72aa984ae031'   -- Joao Gabriel Rebelo Diogo (1º cadastro; re-arma 72cf7ce0)
    )
    AND followup_2_sent_at IS NULL
    AND followup_1_sent_at IS NOT NULL
    AND whatsapp_sent_at >= '2026-11-13T22:00:00Z'
    AND whatsapp_sent_at <  '2026-12-08T23:00:00Z';

  GET DIAGNOSTICS n = ROW_COUNT;
  RAISE NOTICE 'reenvio zapi duplicados: % cadastro(s) com sequência encerrada (esperado 2)', n;
END $$;
