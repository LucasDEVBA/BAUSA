-- ════════════════════════════════════════════════════════════════════════════
-- Migration: form_submissions.idioma — idioma em que a família preencheu o
--            formulário (pt | en | es)                 | public, uat, dev
-- Contexto (quadro do fluxo de boas-vindas, validado pelo CEO em 09/12/2026):
--   as mensagens automáticas que saem DEPOIS do formulário (e-mail
--   "Candidatura recebida", WhatsApp inicial, follow-ups 1 e 2 e "reunião
--   confirmada") passam a sair no idioma da família. O site grava aqui o
--   locale ATIVO no envio (/en/forms → 'en', /es/forms → 'es', raiz → 'pt').
--   landing_url NÃO serve: é a 1ª página da sessão, não a do envio.
--
-- Segurança do rollout:
--   - Aditiva, sem rewrite: ADD COLUMN com DEFAULT constante (PG ≥ 11) só
--     grava o default no catálogo. Linhas existentes leem 'pt' — exatamente
--     o idioma em que já recebiam tudo. ALTER TABLE não dispara trigger de
--     linha nem webhook do Supabase: nenhuma mensagem sai por causa dela.
--   - NULLABLE de propósito: o cadastro do lead nunca pode falhar por causa
--     do idioma. NULL (ou valor desconhecido, se o CHECK um dia mudar) = PT
--     nas CFs (fallback travado por tests/mensagens-idioma.test.js).
--   - CHECK com os 3 idiomas do site. O formulário normaliza antes de enviar
--     (whitelist), então o CHECK só barra escrita fora do site.
--   - Grants: anon/authenticated/service_role têm grant de TABELA em
--     form_submissions nos 3 schemas → a coluna nova já nasce coberta.
--   - Coluna escrita pelo próprio formulário (anon) — NÃO entra na trava de
--     mass-assignment fs_anon_campos_servidor (não decide fila nem gate).
-- Idempotente: ADD COLUMN IF NOT EXISTS pula a coluna E o CHECK inline.
-- uat/dev: gate por TABELA (to_regclass), nunca só pelo schema.
-- ════════════════════════════════════════════════════════════════════════════

-- ─── PUBLIC (PRD) ───
ALTER TABLE public.form_submissions
  ADD COLUMN IF NOT EXISTS idioma text DEFAULT 'pt'
    CONSTRAINT form_submissions_idioma_check CHECK (idioma IN ('pt', 'en', 'es'));

COMMENT ON COLUMN public.form_submissions.idioma IS
  'Idioma do formulário no envio (pt|en|es; default pt). Escolhe o idioma das mensagens automáticas pós-formulário. NULL/desconhecido = pt.';

-- ─── UAT ───
DO $$ BEGIN
  IF to_regclass('uat.form_submissions') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE uat.form_submissions '
         || 'ADD COLUMN IF NOT EXISTS idioma text DEFAULT ''pt'' '
         || 'CONSTRAINT form_submissions_idioma_check CHECK (idioma IN (''pt'', ''en'', ''es''))';
    EXECUTE 'COMMENT ON COLUMN uat.form_submissions.idioma IS '
         || '''Idioma do formulário no envio (pt|en|es; default pt). NULL/desconhecido = pt.''';
  END IF;
END $$;

-- ─── DEV ───
DO $$ BEGIN
  IF to_regclass('dev.form_submissions') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE dev.form_submissions '
         || 'ADD COLUMN IF NOT EXISTS idioma text DEFAULT ''pt'' '
         || 'CONSTRAINT form_submissions_idioma_check CHECK (idioma IN (''pt'', ''en'', ''es''))';
    EXECUTE 'COMMENT ON COLUMN dev.form_submissions.idioma IS '
         || '''Idioma do formulário no envio (pt|en|es; default pt). NULL/desconhecido = pt.''';
  END IF;
END $$;

-- Recarrega o cache de schema do PostgREST: o formulário envia a coluna nova
-- logo após o deploy do site.
NOTIFY pgrst, 'reload schema';
