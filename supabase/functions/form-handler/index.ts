import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.38.4"

// LEGADO: o formulário público (apps/web FormsPage) grava DIRETO no PostgREST
// com a anon key — não passa por aqui. Esta função segue publicada (o deploy
// de supabase/** a republica) e usa a SERVICE ROLE, então é um segundo
// caminho de escrita que não passa pelas travas do role anon. Endurecida no
// T23: só aceita os campos do formulário (mass-assignment), SÓ INSERE (nunca
// sobrescreve lead) e valida a data de nascimento com A MESMA função do banco
// (RPC public.fs_motivo_nascimento_invalido, migration
// *_form_submissions_validar_nascimento.sql — o deploy roda o db push antes
// de republicar esta função).

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

// Espelho do payload de FormsPage.onSubmit — nada de classificação, aprovação,
// carimbos de envio ou reunião (colunas que só o servidor escreve).
const CAMPOS_PERMITIDOS = new Set([
  'submission_id', 'email', 'athlete_name', 'birth_date', 'age', 'athlete_whatsapp',
  'school_year', 'current_school', 'school_city_state', 'education_model', 'start_timing',
  'project_direction', 'investment_range', 'position', 'club_history', 'achievements',
  'instagram', 'video_highlights', 'academic_performance', 'english_level',
  'behavioral_profile', 'youth_commitment', 'family_decision_structure', 'guardian_name',
  'guardian_email', 'guardian_whatsapp', 'guardian_profession', 'guardian_profession_2',
  'guardian_name_2', 'guardian_whatsapp_2', 'guardian_email_2', 'viajou_exterior',
  'como_conheceu', 'address_country', 'address_cep', 'address_street', 'address_number',
  'address_complement', 'address_neighborhood', 'address_city', 'address_state', 'notes',
  'user_agent', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term',
  'utm_id', 'referrer_url', 'landing_url', 'session_id', 'cta_source', 'device_type',
  'form_started_at',
  // Sinais da API de Conversões do Meta (dados do cliente, como user_agent)
  'ip_address', 'meta_fbp', 'meta_fbc',
  // Idioma do formulário (pt|en|es) — escolhe o idioma das mensagens automáticas
  'idioma',
])

// Mesma whitelist do CHECK de form_submissions.idioma. Fora dela o campo é
// descartado e vale o default da coluna (pt): o cadastro nunca falha por isso.
const IDIOMAS = new Set(['pt', 'en', 'es'])

// Mesmas mensagens (PT) do front e do trigger do banco, por motivo da RPC.
const MENSAGEM_NASCIMENTO: Record<string, string> = {
  ausente: 'Data de nascimento é obrigatória',
  formato: 'Data de nascimento inválida',
  futuro: 'A data de nascimento não pode ser no futuro',
  incoerente_serie:
    'A data de nascimento não combina com a série escolhida — confira o ano de nascimento do atleta (não o do responsável)',
  fora_faixa: 'Confira o ano de nascimento do atleta (não o do responsável)',
}

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), {
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    status,
  })

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const supabaseClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    )

    const bruto = await req.json()
    const formData: Record<string, unknown> = Object.fromEntries(
      Object.entries(bruto && typeof bruto === 'object' ? bruto : {})
        .filter(([campo]) => CAMPOS_PERMITIDOS.has(campo)),
    )
    if ('idioma' in formData && !IDIOMAS.has(String(formData.idioma))) {
      delete formData.idioma
    }

    if (!formData.submission_id || !formData.email || !formData.athlete_name) {
      return json({ error: 'submission_id, email e athlete_name são obrigatórios' }, 400)
    }

    // Data de nascimento: a MESMA regra do banco (folga de 1 ano e referência
    // = amanhã em BRT, igual ao trigger do role anon).
    const amanhaBrt = new Date(Date.now() + 86_400_000)
      .toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })
    const { data: motivo, error: rpcError } = await supabaseClient.rpc('fs_motivo_nascimento_invalido', {
      p_birth_date: typeof formData.birth_date === 'string' ? formData.birth_date : null,
      p_school_year: typeof formData.school_year === 'string' ? formData.school_year : null,
      p_ref: amanhaBrt,
      p_folga_anos: 1,
    })
    if (rpcError) {
      // Sem a função do banco não há como validar: recusa (nenhum caller
      // legítimo usa esta função; o formulário grava direto no PostgREST).
      console.error(JSON.stringify({
        level: 'error', action: 'form_handler_nascimento_rpc_falhou',
        submission_id: formData.submission_id, code: rpcError.code,
      }))
      return json({ error: 'Não foi possível validar a data de nascimento' }, 503)
    }
    if (typeof motivo === 'string' && motivo) {
      console.warn(JSON.stringify({
        level: 'warn', action: 'form_handler_nascimento_invalido',
        submission_id: formData.submission_id, motivo,
      }))
      return json({ error: MENSAGEM_NASCIMENTO[motivo] ?? MENSAGEM_NASCIMENTO.formato }, 400)
    }

    console.log(JSON.stringify({
      level: 'info', action: 'form_handler_submission', submission_id: formData.submission_id,
    }))

    // 1. Salvar no Banco de Dados (Postgres)
    // SÓ INSERE (ignoreDuplicates → ON CONFLICT DO NOTHING): com a service
    // role, o upsert antigo deixava qualquer portador da anon key (pública)
    // SOBRESCREVER contato/e-mail de um lead existente pelo submission_id —
    // que o anon consegue ler. Nenhum caller legítimo reenviava pelo mesmo id.
    const { error: dbError } = await supabaseClient
      .from('form_submissions')
      .upsert({
        ...formData,
        status: 'new',
        updated_at: new Date().toISOString()
      }, { onConflict: 'submission_id', ignoreDuplicates: true })

    if (dbError) throw dbError

    // 2. Enviar E-mail via Resend
    const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY')
    if (RESEND_API_KEY) {
      try {
        await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${RESEND_API_KEY}`,
          },
          body: JSON.stringify({
            from: 'Elite Portal <onboarding@resend.dev>',
            to: ['contato@bolsaatletausa.com'],
            subject: `Novo Lead: ${formData.athlete_name}`,
            html: `
              <h2>Nova Inscrição Recebida</h2>
              <p><strong>Atleta:</strong> ${formData.athlete_name}</p>
              <p><strong>Data de Nascimento:</strong> ${formData.birth_date ?? "-"}</p>
              <p><strong>Idade:</strong> ${formData.age != null ? formData.age + " anos" : "-"}</p>
              <p><strong>E-mail:</strong> ${formData.email}</p>
              <p><strong>WhatsApp:</strong> ${formData.guardian_whatsapp}</p>
              <p><strong>Posição:</strong> ${formData.position}</p>
              <p><strong>Investimento:</strong> ${formData.investment_range}</p>
              <br>
              <p>Acesse o painel administrativo para ver todos os detalhes.</p>
            `,
          }),
        })
      } catch (e) {
        console.error("Email error:", e.message)
      }
    }

    // 3. Salvar no Google Sheets (Via Webhook ou API)
    // Para garantir persistência 100%, você pode usar um webhook do Make aqui
    // ou a integração direta se a Service Account estiver configurada.

    return json({ success: true, message: "Submission processed" }, 200)

  } catch (error) {
    return json({ error: error.message }, 400)
  }
})
