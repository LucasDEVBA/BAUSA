-- ════════════════════════════════════════════════════════════════════════
-- Migration: links fixos da Avaliação Estratégica (chatbot de boas-vindas)
-- Aplica em: public, uat, dev (só onde links_curtos existe)
-- ════════════════════════════════════════════════════════════════════════
--
-- O bot de boas-vindas deixa de criar um link curto por conversa
-- (bolsaatletausa.com/l/w…, "link estranho" no WhatsApp) e passa a usar 3
-- links fixos do encurtador do Engine, um por idioma:
--
--   bolsaatletausa.com/avaliacao   → formulário PT
--   bolsaatletausa.com/evaluation  → formulário EN
--   bolsaatletausa.com/evaluacion  → formulário ES
--
-- Nenhum dado do contato vai no link: quem preencheu é casado pelo telefone
-- (o funil do painel já faz isso). `cliques` vira o total de cliques do bot.
--
-- Os slugs ficam na raiz do domínio (o middleware do site reescreve
-- /<slug> → /l/<slug>) e precisam continuar fora de RESERVED_ROOT_SEGMENTS
-- (apps/web) e de SLUGS_RESERVADOS (apps/crm).
--
-- ON CONFLICT DO NOTHING: rodar de novo não duplica nem sobrescreve um link
-- que o CEO tenha editado no Engine. Forward-only, idempotente.
-- ════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  s TEXT;
BEGIN
  FOREACH s IN ARRAY ARRAY['public', 'uat', 'dev'] LOOP
    -- uat/dev são incompletos: decide pela TABELA, não pelo schema.
    IF EXISTS (
      SELECT 1 FROM information_schema.tables
       WHERE table_schema = s AND table_name = 'links_curtos'
    ) THEN
      EXECUTE format($sql$
        INSERT INTO %I.links_curtos
          (slug, destino, titulo, utm_source, utm_medium, utm_campaign, utm_content)
        VALUES
          ('avaliacao',
           'https://www.bolsaatletausa.com/forms?utm_source=whatsapp&utm_medium=chatbot&utm_campaign=boas_vindas&utm_content=pt',
           'Chatbot WhatsApp · Avaliação Estratégica (PT)', 'whatsapp', 'chatbot', 'boas_vindas', 'pt'),
          ('evaluation',
           'https://www.bolsaatletausa.com/en/forms?utm_source=whatsapp&utm_medium=chatbot&utm_campaign=boas_vindas&utm_content=en',
           'Chatbot WhatsApp · Strategic Assessment (EN)', 'whatsapp', 'chatbot', 'boas_vindas', 'en'),
          ('evaluacion',
           'https://www.bolsaatletausa.com/es/forms?utm_source=whatsapp&utm_medium=chatbot&utm_campaign=boas_vindas&utm_content=es',
           'Chatbot WhatsApp · Evaluación Estratégica (ES)', 'whatsapp', 'chatbot', 'boas_vindas', 'es')
        ON CONFLICT (slug) DO NOTHING
      $sql$, s);
    END IF;
  END LOOP;
END
$$;
