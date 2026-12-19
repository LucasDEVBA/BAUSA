const functions = require('@google-cloud/functions-framework');
const https = require('https');
const { google } = require('googleapis');

const { resolverIdioma, temTraducao, montarConfirmacaoReuniao } = require('./idioma');

// ─── Configuração ─────────────────────────────────────────────
const WEBHOOK_SECRET          = process.env.WEBHOOK_SECRET;
const SUPABASE_URL            = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_KEY    = process.env.SUPABASE_SERVICE_KEY;
const SUPABASE_SCHEMA         = process.env.SUPABASE_SCHEMA || 'public';
// Runs de observabilidade vão p/ public SEMPRE — o Engine (apps/crm) lê public em todos os ambientes, igual ao whatsapp_mensagens da zapi-inbox. NÃO usar SUPABASE_SCHEMA aqui.
const RUNS_SCHEMA = 'public';
// Aviso in-app de "reunião de lead fora do pipeline" (T14): o sininho é do
// Engine, que lê public em todo ambiente → grava em public. E SÓ a instância
// de produção avisa: a de UAT casa leads de uat.form_submissions, e um aviso
// no sininho de PRD apontando para um lead que não existe em public seria
// link quebrado (mesmo gate "só age em produção" do monitor-health).
const NOTIF_SCHEMA = 'public';
const AVISO_FORA_PIPELINE_ATIVO = SUPABASE_SCHEMA === 'public';
// Confirmação de presença (fluxo-engine): liberar o horário de quem remarcou e
// mandar a "Reunião confirmada" do novo agendamento. Deals só existem em
// public, então só a instância de produção age (mesmo gate do aviso acima).
const PRESENCA_ATIVA_NESTE_AMBIENTE = SUPABASE_SCHEMA === 'public';
const SEND_WHATSAPP_URL       = process.env.SEND_WHATSAPP_URL;
const SYNC_LEADS_URL          = process.env.SYNC_LEADS_URL;
const SERVICE_ACCOUNT_EMAIL   = process.env.SERVICE_ACCOUNT_EMAIL;
const GOOGLE_CALENDAR_ID      = process.env.GOOGLE_CALENDAR_ID;
const CEO_WHATSAPP            = process.env.CEO_WHATSAPP || '';
const ZAPI_INSTANCE_ID        = process.env.ZAPI_INSTANCE_ID;
const ZAPI_TOKEN              = process.env.ZAPI_TOKEN;
const ZAPI_CLIENT_TOKEN       = process.env.ZAPI_CLIENT_TOKEN;
const RAW_KEY                 = process.env.SERVICE_ACCOUNT_PRIVATE_KEY || '';
const SERVICE_ACCOUNT_PRIVATE_KEY = RAW_KEY
  .replace(/^["']|["']$/g, '')
  .replace(/\\n/g, '\n')
  .replace(/\\\\n/g, '\n');

// ─── Log estruturado ──────────────────────────────────────────
const log = (level, action, details = {}) => {
  console.log(JSON.stringify({ level, action, ...details }));
};

// ─── HTTP helper com timeout ──────────────────────────────────
const httpRequest = (url, options, postData) => {
  return new Promise((resolve, reject) => {
    const parsedUrl = new URL(url);
    const reqOptions = {
      hostname: parsedUrl.hostname,
      path: parsedUrl.pathname + parsedUrl.search,
      method: options.method || 'GET',
      headers: options.headers || {},
      timeout: options.timeoutMs || 30000,
    };
    const req = https.request(reqOptions, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ statusCode: res.statusCode, body }));
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('Timeout')); });
    if (postData) req.write(postData);
    req.end();
  });
};

// ─── Buscar eventos recentes do Calendar ──────────────────────
// Escopo calendar.events (leitura+escrita de eventos): o list continua igual
// e habilita o patch do título com o nome do atleta (abaixo).
const buildCalendarClient = () => {
  const auth = new google.auth.JWT(
    SERVICE_ACCOUNT_EMAIL,
    undefined,
    SERVICE_ACCOUNT_PRIVATE_KEY,
    ['https://www.googleapis.com/auth/calendar.events'],
  );
  return google.calendar({ version: 'v3', auth });
};

// ─── Nome do atleta no título do evento ───────────────────────
// O Google Booking cria o evento com título genérico ("Reunião Estratégica
// Individual (Responsável)"). Depois do match, acrescentamos o nome do
// atleta — o CEO enxerga QUEM é a reunião direto no Calendar/Agenda.
// Fail-safe: falha (ex.: SA sem permissão de escrita) só loga e segue.
const patchEventTitle = async (event, athleteName) => {
  try {
    const nome = String(athleteName || '').trim();
    if (!event?.id || !nome) return false;
    const summary = String(event.summary || '');
    if (summary.toLowerCase().includes(nome.toLowerCase())) return false;
    const calendar = buildCalendarClient();
    await calendar.events.patch({
      calendarId: GOOGLE_CALENDAR_ID,
      eventId: event.id,
      requestBody: { summary: `${summary} — ${nome}` },
    });
    log('INFO', 'event_title_patched', { eventId: event.id });
    return true;
  } catch (error) {
    log('WARN', 'event_title_patch_failed', { eventId: event?.id, error: error.message });
    return false;
  }
};

const getRecentEvents = async (sinceMinutes = 10) => {
  const auth = new google.auth.JWT(
    SERVICE_ACCOUNT_EMAIL,
    undefined,
    SERVICE_ACCOUNT_PRIVATE_KEY,
    ['https://www.googleapis.com/auth/calendar.events'],
  );

  const calendar = google.calendar({ version: 'v3', auth });

  // Buscar eventos modificados/criados nos últimos N minutos
  const updatedMin = new Date(Date.now() - sinceMinutes * 60 * 1000).toISOString();

  const response = await calendar.events.list({
    calendarId: GOOGLE_CALENDAR_ID,
    updatedMin,
    maxResults: 50,
    orderBy: 'updated',
    showDeleted: false,
  });

  return response.data.items || [];
};

// ─── Extrair telefone da descrição do evento ──────────────────
// Eventos numa JANELA de datas (não por updatedMin).
// O webhook olha `updatedMin` — só pega o que mudou agora. Para
// reconciliar e para desenhar a agenda é preciso olhar o intervalo,
// senão um evento cuja notificação se perdeu nunca mais é visto.
// PAGINA de verdade. Sem isto o corte é silencioso E no lugar errado:
// como a ordem é `startTime` crescente, uma única página traz os eventos
// mais ANTIGOS da janela e descarta o futuro. Com a agenda de 300 dias
// (−120/+180) a tela chegou a devolver 250 eventos que paravam 5 semanas
// atrás — ZERO reuniões de hoje em diante (verificado em PRD, 12/08/2026).
const PAGINAS_MAX = 8;          // teto de segurança: 8 × 250 = 2000 eventos
const POR_PAGINA = 250;

const getEventsInWindow = async (timeMin, timeMax) => {
  const auth = new google.auth.JWT(
    SERVICE_ACCOUNT_EMAIL,
    undefined,
    SERVICE_ACCOUNT_PRIVATE_KEY,
    ['https://www.googleapis.com/auth/calendar.events'],
  );
  const calendar = google.calendar({ version: 'v3', auth });

  const todos = [];
  let pageToken;
  for (let pagina = 0; pagina < PAGINAS_MAX; pagina++) {
    const response = await calendar.events.list({
      calendarId: GOOGLE_CALENDAR_ID,
      timeMin,
      timeMax,
      maxResults: POR_PAGINA,
      singleEvents: true,    // expande recorrências em ocorrências reais
      orderBy: 'startTime',
      showDeleted: false,
      pageToken,
    });
    todos.push(...(response.data.items || []));
    pageToken = response.data.nextPageToken;
    if (!pageToken) return todos;
  }

  // Estourou o teto: melhor avisar alto do que devolver silenciosamente
  // uma agenda pela metade — foi exatamente esse silêncio o problema.
  log('WARN', 'events_window_truncated', {
    timeMin, timeMax, retornados: todos.length, paginasMax: PAGINAS_MAX,
  });
  return todos;
};

// O Booking do Google escreve o telefone numa linha só, no formato que o
// lead digitou. Os padrões antigos exigiam dígitos contíguos, então
// `(27)999182178` — parêntese colado — não casava com NENHUM deles e a
// função devolvia null: o lead existia, tinha telefone certo no cadastro,
// e a reunião nunca era detectada. Descoberto em 12/08/2026 com uma
// reunião que ficou 12 dias fora do CRM.
const extractPhoneFromEvent = (event) => {
  const description = event.description || '';

  // 1. Rótulo explícito ("Telefone: ..."), tolerando qualquer formatação.
  const rotulado = description.match(
    /(?:telefone|phone|whatsapp|celular|tel)[:\s]*([+\d\s()\-.]{9,25})/i,
  );
  if (rotulado) {
    const digitos = rotulado[1].replace(/\D/g, '');
    if (digitos.length >= 9 && digitos.length <= 15) return digitos;
  }

  // 2. Linha que é SÓ um telefone. Exigir a linha inteira evita casar com
  //    data, CEP ou id que apareçam no meio de uma frase — um falso
  //    positivo aqui vincularia a reunião ao lead errado.
  const linhas = description.split(/\r?\n|<br\s*\/?>/i);
  for (const bruta of linhas) {
    const texto = bruta.replace(/<[^>]*>/g, '').trim();
    if (!texto || !/^\+?[\d\s()\-.]{9,25}$/.test(texto)) continue;
    const digitos = texto.replace(/\D/g, '');
    if (digitos.length >= 9 && digitos.length <= 15) return digitos;
  }

  return null;
};

// ─── Buscar lead por email ou telefone ────────────────────────
// Usa ilike com sufixo dos últimos 9-10 dígitos para match independente de DDI/formato
const findLeadByContact = async (email, phone, schema = SUPABASE_SCHEMA) => {
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) return null;

  const conditions = [];
  if (email) {
    conditions.push(`guardian_email.eq.${encodeURIComponent(email)}`);
    conditions.push(`email.eq.${encodeURIComponent(email)}`);
  }

  if (phone) {
    // Extrair últimos 9-10 dígitos (número local sem DDI/DDD variável)
    const digits = phone.replace(/\D/g, '');
    const suffix = digits.length >= 10 ? digits.slice(-10) : digits.slice(-9);
    conditions.push(`guardian_whatsapp.like.*${suffix}`);
    conditions.push(`athlete_whatsapp.like.*${suffix}`);
  }

  if (conditions.length === 0) return null;

  const filter = `or=(${conditions.join(',')})`;
  // IMPORTANTE: select=* é obrigatório aqui porque o lead retornado é repassado
  // ao sync-elite-leads (triggerSyncLeads abaixo). O sync-leads/buildRow
  // sobrescreve TODAS as colunas A-BG do Google Sheets, tratando qualquer
  // campo undefined como string vazia. Um SELECT incompleto apaga endereço,
  // esporte, escola, qualificação, follow-ups e UTMs da planilha.
  // Bug histórico (2026-04-10 → 2026-05-28): 42 leads afetados.
  // Lead excluído (soft delete) não pode "capturar" a reunião de um homônimo.
  const url = `${SUPABASE_URL}/rest/v1/form_submissions?${filter}&deleted_at=is.null&select=*&limit=1`;

  const result = await httpRequest(url, {
    method: 'GET',
    headers: {
      'apikey': SUPABASE_SERVICE_KEY,
      'Authorization': `Bearer ${SUPABASE_SERVICE_KEY}`,
      'Accept-Profile': schema,
    },
  });

  const leads = JSON.parse(result.body);
  return Array.isArray(leads) && leads.length > 0 ? leads[0] : null;
};

// ─── Marcar reunião no Supabase (CAS atômico) ─────────────────
// Retorna true APENAS se foi a instância que efetivamente atualizou
// (lead estava com meeting_scheduled != true). Se outra notificação
// já marcou — ou o lead já tinha reunião marcada — retorna false.
// Filtro `not.is.true` cobre os casos `false` (default da coluna) e `null`.
// ─── Matching evento → lead (compartilhado) ───────────────────
// Usado pelo webhook (push do Google), pela reconciliação e pela
// listagem da Agenda. Precisa ser UM só: se o webhook e a varredura
// casassem por critérios diferentes, a tela mostraria um vínculo que
// a automação não enxerga.
const matchLeadForEvent = async (attendeeEmails, phone, schema = SUPABASE_SCHEMA) => {
  for (const email of attendeeEmails) {
    const lead = await findLeadByContact(email, phone, schema);
    if (lead) return lead;
  }
  // Sem e-mail conhecido, o telefone da descrição ainda identifica.
  if (phone) return findLeadByContact(null, phone, schema);
  return null;
};

// Dados do evento que a Agenda precisa — sem tocar no banco.
const resumirEvento = (event) => ({
  eventId: event.id,
  titulo: event.summary || '(sem título)',
  inicio: event.start?.dateTime || event.start?.date || null,
  fim: event.end?.dateTime || event.end?.date || null,
  diaInteiro: !event.start?.dateTime,
  meetLink: event.hangoutLink || event.conferenceData?.entryPoints?.[0]?.uri || null,
  htmlLink: event.htmlLink || null,
  emails: (event.attendees || []).map((a) => a.email).filter(Boolean),
  telefone: extractPhoneFromEvent(event),
  descricao: (event.description || '').slice(0, 2000),
  status: event.status,
});

const markMeetingScheduled = async (leadId) => {
  const url = `${SUPABASE_URL}/rest/v1/form_submissions?id=eq.${leadId}&meeting_scheduled=not.is.true`;

  const result = await httpRequest(url, {
    method: 'PATCH',
    headers: {
      'apikey': SUPABASE_SERVICE_KEY,
      'Authorization': `Bearer ${SUPABASE_SERVICE_KEY}`,
      'Content-Profile': SUPABASE_SCHEMA,
      'Content-Type': 'application/json',
      'Prefer': 'return=representation',
    },
  }, JSON.stringify({
    meeting_scheduled: true,
    meeting_scheduled_at: new Date().toISOString(),
  }));

  if (result.statusCode >= 400) return false;

  try {
    const updated = JSON.parse(result.body || '[]');
    return Array.isArray(updated) && updated.length > 0;
  } catch {
    return false;
  }
};

// ─── Mover deal para reuniao_marcada ──────────────────────────
const moveDealToReuniao = async (leadId, event) => {
  // Buscar atleta
  const atletaUrl = `${SUPABASE_URL}/rest/v1/atletas?form_submission_id=eq.${leadId}&deleted_at=is.null&select=id`;
  const atletaRes = await httpRequest(atletaUrl, {
    method: 'GET',
    headers: {
      'apikey': SUPABASE_SERVICE_KEY,
      'Authorization': `Bearer ${SUPABASE_SERVICE_KEY}`,
      'Accept-Profile': SUPABASE_SCHEMA,
    },
  });

  const atletas = JSON.parse(atletaRes.body);
  if (!Array.isArray(atletas) || atletas.length === 0) return false;

  const atletaId = atletas[0].id;

  // Buscar deal ativo
  // Etapas de onde um deal PODE ir para reuniao_marcada. `contato_feito`
  // entrou no processo de 9 estágios (2026-08) e ficou de fora deste
  // filtro: um lead abordado ativamente que agendasse reunião não seria
  // movido — a reunião existia no Calendar e o funil não sabia.
  const dealUrl = `${SUPABASE_URL}/rest/v1/deals?atleta_id=eq.${atletaId}`
    + `&etapa=in.(lead,contato_feito)&deleted_at=is.null&select=id`;
  const dealRes = await httpRequest(dealUrl, {
    method: 'GET',
    headers: {
      'apikey': SUPABASE_SERVICE_KEY,
      'Authorization': `Bearer ${SUPABASE_SERVICE_KEY}`,
      'Accept-Profile': SUPABASE_SCHEMA,
    },
  });

  const deals = JSON.parse(dealRes.body);
  if (!Array.isArray(deals) || deals.length === 0) return false;

  const dealId = deals[0].id;
  const meetLink = event.hangoutLink || event.htmlLink || '';
  const meetDate = event.start?.dateTime || event.start?.date || null;

  const updateUrl = `${SUPABASE_URL}/rest/v1/deals?id=eq.${dealId}`;
  const updateRes = await httpRequest(updateUrl, {
    method: 'PATCH',
    headers: {
      'apikey': SUPABASE_SERVICE_KEY,
      'Authorization': `Bearer ${SUPABASE_SERVICE_KEY}`,
      'Content-Profile': SUPABASE_SCHEMA,
      'Content-Type': 'application/json',
    },
  }, JSON.stringify({
    etapa: 'reuniao_marcada',
    etapa_anterior: 'lead',
    google_calendar_event_id: event.id || 'detected',
    next_action: 'Preparar para reunião',
    data_proxima_acao: meetDate ? meetDate.split('T')[0] : new Date().toISOString().split('T')[0],
    reuniao_agendada_at: new Date().toISOString(),
    reuniao_data: meetDate,
    reuniao_link: meetLink,
  }));

  return updateRes.statusCode < 400;
};

// ─── Reunião de lead FORA do pipeline (T14) ───────────────────
// moveDealToReuniao só move deal em lead/contato_feito. Quando ele devolve
// false, o lead pode estar (a) SEM deal — INVALIDO, FRIO, INCOMPLETO,
// pendente na fila — ou (b) com deal parado fora do funil ativo (perdido,
// aguardando_timing, projeto_futuro). Nos dois casos a reunião existe no
// Calendar e o Engine não mostrava NADA: Samuel (INVALIDO, 21/09) e Clara
// (FRIO, 08/09) ficaram invisíveis. Deal em reuniao_marcada ou além é o
// normal (2ª reunião, remarcação) → sem aviso.
//
// SÓ AVISA o CEO/CTO no sininho. Nunca cria deal, nunca muda classe nem
// aprovação, nunca manda mensagem ao lead — a decisão é humana (dossiê).
const ETAPAS_DEAL_PARADO = {
  perdido: 'Perdido',
  aguardando_timing: 'Aguardando timing',
  projeto_futuro: 'Projeto futuro',
};

// 'sem_deal' | 'deal_parado' | 'no_pipeline'. Lança em erro HTTP — quem
// chama (avisarReuniaoForaDoPipeline) é à prova de falha.
const diagnosticarVinculoPipeline = async (leadId) => {
  const headers = {
    'apikey': SUPABASE_SERVICE_KEY,
    'Authorization': `Bearer ${SUPABASE_SERVICE_KEY}`,
    'Accept-Profile': SUPABASE_SCHEMA,
  };
  const atletaRes = await httpRequest(
    `${SUPABASE_URL}/rest/v1/atletas?form_submission_id=eq.${encodeURIComponent(leadId)}` +
      '&deleted_at=is.null&select=id&limit=1',
    { method: 'GET', headers, timeoutMs: 5000 },
  );
  if (atletaRes.statusCode >= 400) throw new Error(`atletas HTTP ${atletaRes.statusCode}`);
  const atletas = JSON.parse(atletaRes.body || '[]');
  if (!Array.isArray(atletas) || atletas.length === 0) {
    return { situacao: 'sem_deal', dealId: null, etapa: null };
  }

  const dealRes = await httpRequest(
    `${SUPABASE_URL}/rest/v1/deals?atleta_id=eq.${encodeURIComponent(atletas[0].id)}` +
      '&deleted_at=is.null&select=id,etapa&order=created_at.desc&limit=10',
    { method: 'GET', headers, timeoutMs: 5000 },
  );
  if (dealRes.statusCode >= 400) throw new Error(`deals HTTP ${dealRes.statusCode}`);
  const deals = JSON.parse(dealRes.body || '[]');
  if (!Array.isArray(deals) || deals.length === 0) {
    return { situacao: 'sem_deal', dealId: null, etapa: null };
  }
  // Qualquer deal ativo no funil (reunião ou além) = está no pipeline.
  const ativo = deals.find((d) => !ETAPAS_DEAL_PARADO[d.etapa]);
  if (ativo) return { situacao: 'no_pipeline', dealId: ativo.id, etapa: ativo.etapa };
  return { situacao: 'deal_parado', dealId: deals[0].id, etapa: deals[0].etapa };
};

// "08/10 às 14:30" (BRT) — curto, cabe no sininho.
const formatarQuandoCurto = (event) => {
  const inicio = event?.start?.dateTime;
  if (!inicio) return 'data a confirmar';
  const d = new Date(inicio);
  if (Number.isNaN(d.getTime())) return 'data a confirmar';
  const data = d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: 'America/Sao_Paulo' });
  const hora = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' });
  return `${data} às ${hora}`;
};

// Conteúdo da notificação (função pura — o guard roda de verdade).
// PII: só o nome do atleta (mesma regra das runs) — nada de telefone/e-mail.
const montarAvisoForaDoPipeline = (lead, event, diag) => {
  const nome = String(lead.athlete_name || 'Lead sem nome').trim().slice(0, 80);
  const quando = formatarQuandoCurto(event);
  const semDeal = diag.situacao === 'sem_deal';
  const etapaRotulo = ETAPAS_DEAL_PARADO[diag.etapa] || diag.etapa || '—';
  return {
    titulo: semDeal
      ? `Reunião detectada — ${nome} está fora do pipeline`
      : `Reunião detectada — ${nome} está em "${etapaRotulo}"`,
    mensagem: semDeal
      ? `Reunião marcada para ${quando}. Classificação: ${lead.qualification_classification || 'sem classificação'}` +
        ` · aprovação: ${lead.aprovacao_status || 'sem decisão'}. O lead não tem deal no pipeline — abra o dossiê` +
        ' e decida (aprovar, resgatar ou reprovar). Nenhuma mensagem extra foi enviada ao lead.'
      : `Reunião marcada para ${quando}, mas o deal está em "${etapaRotulo}" e não foi movido para Reunião` +
        ' marcada. Revise a etapa no pipeline. Nenhuma mensagem extra foi enviada ao lead.',
    tipo: 'reuniao_fora_pipeline',
    severidade: semDeal ? 'alta' : 'media',
    link: `/leads?lead=${lead.id}`,
    deal_id: diag.dealId || null,
    dedupe_key: `reuniao_fora_pipeline:${lead.id}:${event?.id || 'sem-evento'}`,
  };
};

// Best-effort: NUNCA lança, NUNCA bloqueia confirmação/sync. Idempotência em
// 2 camadas: o CAS de meeting_scheduled (só quem marcou chega aqui) e
// UNIQUE(destinatario_id, dedupe_key) no banco (ignore-duplicates).
const avisarReuniaoForaDoPipeline = async (lead, event, origem) => {
  try {
    if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY || !lead?.id) return false;
    if (!AVISO_FORA_PIPELINE_ATIVO) {
      log('INFO', 'reuniao_fora_pipeline_dry', { leadId: lead.id, schema: SUPABASE_SCHEMA, origem });
      return false;
    }

    const diag = await diagnosticarVinculoPipeline(lead.id);
    if (diag.situacao === 'no_pipeline') return false;

    const headersNotif = {
      'apikey': SUPABASE_SERVICE_KEY,
      'Authorization': `Bearer ${SUPABASE_SERVICE_KEY}`,
      'Accept-Profile': NOTIF_SCHEMA,
    };
    const usersRes = await httpRequest(
      `${SUPABASE_URL}/rest/v1/user_profiles?papel=in.(ceo,cto)&ativo=is.true&select=id`,
      { method: 'GET', headers: headersNotif, timeoutMs: 5000 },
    );
    if (usersRes.statusCode >= 400) throw new Error(`user_profiles HTTP ${usersRes.statusCode}`);
    const users = JSON.parse(usersRes.body || '[]');
    if (!Array.isArray(users) || users.length === 0) {
      log('WARN', 'reuniao_fora_pipeline_sem_destinatario', { leadId: lead.id });
      return false;
    }

    const conteudo = montarAvisoForaDoPipeline(lead, event, diag);
    const postData = JSON.stringify(users.map((u) => ({ destinatario_id: u.id, ...conteudo })));
    const postHeaders = {
      'apikey': SUPABASE_SERVICE_KEY,
      'Authorization': `Bearer ${SUPABASE_SERVICE_KEY}`,
      'Content-Profile': NOTIF_SCHEMA,
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(postData),
    };
    let res = await httpRequest(
      `${SUPABASE_URL}/rest/v1/notificacoes?on_conflict=destinatario_id,dedupe_key`,
      {
        method: 'POST',
        headers: { ...postHeaders, 'Prefer': 'resolution=ignore-duplicates,return=minimal' },
        timeoutMs: 5000,
      },
      postData,
    );
    // Coluna/índice de dedupe ainda inexistentes (CF publicada antes da
    // migration 20261008180000 — 42P10 sem índice, PGRST204 sem coluna):
    // degrada para INSERT simples sem a chave. O CAS já garante 1x.
    if (res.statusCode >= 400 && /42P10|PGRST204|dedupe_key/.test(String(res.body || ''))) {
      const semChave = JSON.stringify(users.map((u) => {
        const { dedupe_key: _ignorada, ...resto } = conteudo;
        return { destinatario_id: u.id, ...resto };
      }));
      res = await httpRequest(
        `${SUPABASE_URL}/rest/v1/notificacoes`,
        {
          method: 'POST',
          headers: { ...postHeaders, 'Content-Length': Buffer.byteLength(semChave), 'Prefer': 'return=minimal' },
          timeoutMs: 5000,
        },
        semChave,
      );
    }
    if (res.statusCode >= 400) {
      throw new Error(`POST notificacoes ${res.statusCode}: ${String(res.body || '').substring(0, 200)}`);
    }

    log('INFO', 'reuniao_fora_pipeline_avisada', {
      leadId: lead.id,
      situacao: diag.situacao,
      etapa: diag.etapa,
      origem,
      destinatarios: users.length,
    });
    return true;
  } catch (err) {
    log('WARN', 'reuniao_fora_pipeline_aviso_falhou', { leadId: lead?.id, origem, error: err.message });
    return false;
  }
};

// ─── Resync de reunião REMARCADA ──────────────────────────────
// Quando o lead reagenda, o Meet cria um NOVO evento (com novo id/link) e é
// nele que a transcrição/anotações do Gemini ficam anexadas. Se o deal
// continuar apontando para o evento original, a CF meeting-transcripts procura
// no evento errado e a transcrição nunca é capturada (incidente 2026-07-10).
//
// Este resync aponta o deal para o evento MAIS RECENTE, sem mover a etapa e
// sem re-notificar (silencioso). Só atualiza para frente (event.start >= a
// reunião atual) para não reverter a um evento antigo quando o webhook
// reprocessa um evento passado. Nunca lança — não faz parte do funil crítico.
const resyncDealMeeting = async (leadId, event, lead = null) => {
  const eventId = event.id;
  if (!eventId) return false;

  // Filtros ANTES de qualquer query (baratos + reduzem falso-positivo):
  //  • exige reunião real do Meet (hangoutLink) — evento interno do CEO que
  //    casa um e-mail/telefone por acaso não tem Meet e é ignorado;
  //  • exige horário FUTURO — o deal aponta sempre para a PRÓXIMA reunião
  //    (cobre remarcação p/ mais cedo OU mais tarde) e nunca reverte a um
  //    evento passado quando o webhook reprocessa um evento antigo.
  const meetDate = event.start?.dateTime || event.start?.date || null;
  if (!meetDate) return false;
  if (!event.hangoutLink) return false;
  if (new Date(meetDate).getTime() <= Date.now()) return false;

  const atletaUrl = `${SUPABASE_URL}/rest/v1/atletas?form_submission_id=eq.${leadId}&deleted_at=is.null&select=id`;
  const atletaRes = await httpRequest(atletaUrl, {
    method: 'GET',
    headers: {
      'apikey': SUPABASE_SERVICE_KEY,
      'Authorization': `Bearer ${SUPABASE_SERVICE_KEY}`,
      'Accept-Profile': SUPABASE_SCHEMA,
    },
  });
  const atletas = JSON.parse(atletaRes.body);
  if (!Array.isArray(atletas) || atletas.length === 0) return false;
  const atletaId = atletas[0].id;

  // Deal ativo mais recente do atleta (já passou de 'lead' na remarcação).
  // Exclui 'perdido' p/ não ressincronizar um deal encerrado.
  const dealUrl = `${SUPABASE_URL}/rest/v1/deals?atleta_id=eq.${atletaId}&deleted_at=is.null` +
    `&etapa=neq.perdido&select=id,google_calendar_event_id,reuniao_confirmacao&order=created_at.desc&limit=1`;
  const dealRes = await httpRequest(dealUrl, {
    method: 'GET',
    headers: {
      'apikey': SUPABASE_SERVICE_KEY,
      'Authorization': `Bearer ${SUPABASE_SERVICE_KEY}`,
      'Accept-Profile': SUPABASE_SCHEMA,
    },
  });
  const deals = JSON.parse(dealRes.body);
  if (!Array.isArray(deals) || deals.length === 0) return false;
  const deal = deals[0];

  // Já aponta para este evento → nada a fazer (idempotente entre ticks).
  if (deal.google_calendar_event_id === eventId) return false;

  const meetLink = event.hangoutLink || event.htmlLink || '';
  // CAS no evento antigo: duas notificações do mesmo agendamento não
  // ressincronizam (nem confirmam) duas vezes.
  const filtroAntigo = deal.google_calendar_event_id
    ? `google_calendar_event_id=eq.${encodeURIComponent(deal.google_calendar_event_id)}`
    : 'google_calendar_event_id=is.null';
  // A família tinha remarcado pela confirmação de presença: este é o novo
  // agendamento. O status antigo é consumido aqui (vale para o evento velho).
  const aposRemarcar = deal.reuniao_confirmacao === 'remarcada';
  const patch = {
    google_calendar_event_id: eventId,
    reuniao_data: meetDate,
    reuniao_link: meetLink,
    reuniao_agendada_at: new Date().toISOString(),
  };
  if (aposRemarcar) {
    Object.assign(patch, { reuniao_confirmacao: null, reuniao_confirmacao_em: null, reuniao_confirmacao_evento: null });
  }
  const updateUrl = `${SUPABASE_URL}/rest/v1/deals?id=eq.${deal.id}&${filtroAntigo}`;
  const updateRes = await httpRequest(updateUrl, {
    method: 'PATCH',
    headers: {
      'apikey': SUPABASE_SERVICE_KEY,
      'Authorization': `Bearer ${SUPABASE_SERVICE_KEY}`,
      'Content-Profile': SUPABASE_SCHEMA,
      'Content-Type': 'application/json',
      'Prefer': 'return=representation',
    },
  }, JSON.stringify(patch));

  if (updateRes.statusCode >= 400) return false;
  let atualizados = [];
  try {
    atualizados = JSON.parse(updateRes.body || '[]');
  } catch {
    atualizados = [];
  }
  if (!Array.isArray(atualizados) || atualizados.length === 0) return false;

  if (aposRemarcar && lead) {
    try {
      await confirmarReuniaoRemarcada(lead, event);
    } catch (err) {
      log('WARN', 'confirmacao_pos_remarcacao_falhou', { eventId, error: err.message });
    }
  }
  return true;
};

// ─── Formatar telefone (E.164) ────────────────────────────────
const formatPhone = (phone) => {
  if (!phone) return null;
  let cleaned = phone.replace(/\D/g, '');
  if (cleaned.startsWith('+')) cleaned = cleaned.substring(1);
  if (cleaned.length <= 11) cleaned = `55${cleaned}`;
  if (cleaned.length < 12) return null;
  return cleaned;
};

// ─── Formatar data/hora do evento ─────────────────────────────
const formatEventDateTime = (event) => {
  const eventDate = event.start?.dateTime
    ? new Date(event.start.dateTime).toLocaleDateString('pt-BR', {
        weekday: 'long', day: '2-digit', month: 'long', year: 'numeric',
        timeZone: 'America/Sao_Paulo',
      })
    : 'Data a confirmar';
  const eventTime = event.start?.dateTime
    ? new Date(event.start.dateTime).toLocaleTimeString('pt-BR', {
        hour: '2-digit', minute: '2-digit',
        timeZone: 'America/Sao_Paulo',
      })
    : '';
  return { eventDate, eventTime };
};

// ─── Enviar via Z-API com link preview ────────────────────────
const sendLinkMessage = async (phone, message, linkUrl, title, description) => {
  const formattedPhone = formatPhone(phone);
  if (!formattedPhone || !ZAPI_INSTANCE_ID || !ZAPI_TOKEN || !ZAPI_CLIENT_TOKEN) {
    log('WARN', 'zapi_skip', { phone, hasZapi: !!ZAPI_INSTANCE_ID });
    return false;
  }

  const url = `https://api.z-api.io/instances/${ZAPI_INSTANCE_ID}/token/${ZAPI_TOKEN}/send-link`;

  const postData = JSON.stringify({
    phone: formattedPhone,
    message,
    linkUrl,
    title,
    linkDescription: description,
    image: 'https://lh3.googleusercontent.com/a-/ALV-UjXKwLrleoe7peDm_g3u_88uIfrh08RcWDpvv2VkH7XIkjMFKWko=s256',
  });

  try {
    const result = await httpRequest(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Client-Token': ZAPI_CLIENT_TOKEN,
      },
    }, postData);

    log('INFO', 'zapi_sent', { phone: formattedPhone, statusCode: result.statusCode });
    return result.statusCode < 400;
  } catch (err) {
    log('WARN', 'zapi_error', { phone, error: err.message });
    return false;
  }
};

// ─── Builders hardcoded das mensagens de confirmação ──────────
// FALLBACK PERMANENTE dos textos custom (scheduler_mensagens.meeting_confirmed)
// — NUNCA remover (guard de CI: tests/calendar-webhook-mensagens.test.js).
const buildLeadMeetingMessage = (name, eventDate, eventTime) => `✅ *Reunião Estratégica Individual confirmada!*

Olá, *${name}*!

Sua reunião com *Leandro Ribeiro* está confirmada.

📅 *Data:* ${eventDate}
🕐 *Horário:* ${eventTime}h (Brasília)

_Recomendamos acessar 5 minutos antes do horário marcado._

Nos vemos em breve!
*Bolsa Atleta USA*`;

const buildCeoMeetingMessage = (athleteName, guardianName, phone, email, eventDate, eventTime) => `🔔 *Nova Reunião Agendada*

*Atleta:* ${athleteName}
*Responsável:* ${guardianName || athleteName}
*Telefone:* ${phone || 'N/A'}
${email ? `*Email:* ${email}` : ''}

📅 *${eventDate}*
🕐 *${eventTime}h*`;

// ─── Textos custom (configuracoes_sistema.scheduler_mensagens) ─
// O CEO edita em /automacoes (chave meeting_confirmed: { lead, ceo }).
// Mesmo padrão da CF send-whatsapp (Fase E): qualquer falha/ausência →
// null e os builders hardcoded acima assumem (fallback permanente).
const fetchMensagensCustom = async () => {
  // Sem credenciais Supabase → fallback total nos builders.
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) return null;

  try {
    const url = `${SUPABASE_URL}/rest/v1/configuracoes_sistema` +
      '?chave=eq.scheduler_mensagens&select=valor&limit=1';
    const result = await httpRequest(url, {
      method: 'GET',
      // 5s (não os 30s default): config degradada não pode atrasar a
      // confirmação instantânea de reunião.
      timeoutMs: 5000,
      headers: {
        'apikey': SUPABASE_SERVICE_KEY,
        'Authorization': `Bearer ${SUPABASE_SERVICE_KEY}`,
        'Accept-Profile': SUPABASE_SCHEMA,
      },
    });

    if (result.statusCode >= 400) {
      throw new Error(`Supabase HTTP ${result.statusCode}`);
    }

    const rows = JSON.parse(result.body);
    const valor = Array.isArray(rows) ? rows[0]?.valor : null;
    // Seed ausente ou formato inesperado → builders assumem (sem erro)
    if (!valor || typeof valor !== 'object') return null;
    return valor;
  } catch (error) {
    log('WARN', 'mensagens_fallback', { error: error.message });
    return null;
  }
};

// ─── Toggles on/off das automações de sistema (/automacoes) ────
// configuracoes_sistema.sistema_automacoes_ativas — campo ausente = ATIVA
// (fail-open). Config indisponível JAMAIS bloqueia o webhook — fallback {}.
const fetchAtivas = async () => {
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) return {};
  try {
    const url = `${SUPABASE_URL}/rest/v1/configuracoes_sistema` +
      '?chave=eq.sistema_automacoes_ativas&select=valor&limit=1';
    const result = await httpRequest(url, {
      method: 'GET',
      // 5s: config degradada não pode atrasar a confirmação instantânea.
      timeoutMs: 5000,
      headers: {
        'apikey': SUPABASE_SERVICE_KEY,
        'Authorization': `Bearer ${SUPABASE_SERVICE_KEY}`,
        'Accept-Profile': SUPABASE_SCHEMA,
      },
    });
    if (result.statusCode >= 400) throw new Error(`Supabase HTTP ${result.statusCode}`);
    const rows = JSON.parse(result.body);
    const valor = Array.isArray(rows) ? rows[0]?.valor : null;
    return valor && typeof valor === 'object' ? valor : {};
  } catch (error) {
    log('WARN', 'ativas_fallback', { error: error.message });
    return {};
  }
};

// Renderiza um texto custom substituindo todos os placeholders (split/join —
// nunca String.replace, que interpreta padrões com $). Retorna null (→ builder
// hardcoded assume) se o texto não existir, não for string ou renderizar
// vazio/whitespace.
const renderTemplate = (texto, vars) => {
  if (!texto || typeof texto !== 'string') return null;

  let rendered = texto;
  for (const [placeholder, valor] of Object.entries(vars)) {
    rendered = rendered.split(placeholder).join(valor);
  }

  if (!rendered.trim()) return null;
  return rendered;
};

// ─── Link premium da reunião (bolsaatletausa.com/meet-strategy-<nome>) ───────────
// O lead NUNCA recebe htmlLink (evento do Calendar do CEO — ele veria "evento
// não encontrado") nem o meet.google.com cru: criamos um link curto de marca
// em links_curtos (public SEMPRE — mesmo padrão do resolveScheduleUrl do
// send-whatsapp) apontando para o Meet. Reagendamento REUSA o slug do mesmo
// atleta (PATCH do destino — o link antigo passa a apontar p/ a reunião nova).
// Qualquer falha → devolve o link do Meet cru (fail-open, nunca bloqueia).
// Espelho TS no Engine: apps/crm/src/lib/actions/agenda.ts.
const SITE_URL = 'https://bolsaatletausa.com';

const slugReuniaoBase = (athleteName) => {
  const primeiro = String(athleteName || '')
    .trim()
    .split(/\s+/)[0]
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  // meet-strategy-<primeiro nome> — formato aprovado pelo CEO (2026-07-11);
  // truncado p/ caber no limite de 40 chars do slug (com folga p/ sufixo -N)
  return primeiro.length >= 2 ? `meet-strategy-${primeiro}`.slice(0, 38) : null;
};

const criarLinkReuniaoPremium = async (athleteName, meetUrl) => {
  if (!meetUrl) return '';
  try {
    if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) return meetUrl;
    const base = slugReuniaoBase(athleteName);
    if (!base) return meetUrl;
    const titulo = `Reunião — ${String(athleteName || '').slice(0, 80)}`;
    const headers = {
      'Content-Type': 'application/json',
      apikey: SUPABASE_SERVICE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
      'Accept-Profile': 'public',
      'Content-Profile': 'public',
    };

    for (const sufixo of ['', '-2', '-3', '-4', '-5']) {
      const slug = `${base}${sufixo}`;
      const postData = JSON.stringify({ slug, destino: meetUrl, titulo });
      const ins = await httpRequest(`${SUPABASE_URL}/rest/v1/links_curtos`, {
        method: 'POST',
        headers: { ...headers, 'Content-Length': Buffer.byteLength(postData), Prefer: 'return=minimal' },
      }, postData);
      if (ins.statusCode < 300) {
        log('INFO', 'link_reuniao_premium_criado', { slug });
        return `${SITE_URL}/${slug}`;
      }
      // Slug ocupado: se for do MESMO atleta, atualiza o destino e reusa
      const get = await httpRequest(
        `${SUPABASE_URL}/rest/v1/links_curtos?slug=eq.${slug}&select=titulo`,
        { headers },
      );
      const rows = get.statusCode < 300 ? JSON.parse(get.body) : [];
      if (Array.isArray(rows) && rows[0] && rows[0].titulo === titulo) {
        const patchData = JSON.stringify({ destino: meetUrl });
        await httpRequest(`${SUPABASE_URL}/rest/v1/links_curtos?slug=eq.${slug}`, {
          method: 'PATCH',
          headers: { ...headers, 'Content-Length': Buffer.byteLength(patchData), Prefer: 'return=minimal' },
        }, patchData);
        log('INFO', 'link_reuniao_premium_reusado', { slug });
        return `${SITE_URL}/${slug}`;
      }
      // Ocupado por outra pessoa (homônimo) → tenta o próximo sufixo
    }
    return meetUrl;
  } catch (err) {
    log('WARN', 'link_reuniao_premium_failed', { error: err.message });
    return meetUrl;
  }
};

// Variáveis suportadas nos textos custom — espelham as interpolações dos
// builders hardcoded. {meet_link} fica disponível, mas o link do Meet SEMPRE
// vai anexado como preview (sendLinkMessage), independente do texto.
// leadMeetLink: link premium (ou home da marca quando o evento não tem Meet)
// — o lead nunca recebe htmlLink.
const buildMeetingVars = (lead, recipientName, phone, event, leadMeetLink) => {
  const { eventDate, eventTime } = formatEventDateTime(event);
  return {
    '{atleta_nome}': lead.athlete_name || 'Atleta',
    '{responsavel_nome}': recipientName || 'Responsável',
    '{telefone}': phone || 'N/A',
    '{email}': lead.email || 'N/A',
    '{meet_link}': leadMeetLink || '',
    '{data_reuniao}': eventDate,
    '{hora_reuniao}': eventTime,
  };
};

// ─── Enviar WhatsApp de confirmação para o lead ───────────────
// customMessage: texto custom já renderizado (null → builder hardcoded).
// leadMeetLink: link premium já resolvido pelo handler (nunca htmlLink).
// idioma: o do formulário (form_submissions.idioma). EN/ES saem com o texto
// aprovado de ./idioma (data/hora no costume do idioma, fuso GMT-3 explícito);
// PT — e idioma nulo/desconhecido — segue o caminho de sempre, intocado.
// Retorna true quando o Z-API confirmou o envio (usado no registro de run).
const sendConfirmationWhatsApp = async (phone, name, event, customMessage, leadMeetLink, idioma = 'pt') => {
  if (!phone) return false;

  const traduzida = montarConfirmacaoReuniao({ idioma, nome: name, dateTime: event.start?.dateTime });
  if (traduzida) {
    const sentTraduzida = await sendLinkMessage(
      phone, traduzida.mensagem, leadMeetLink || SITE_URL, traduzida.cardTitulo, traduzida.cardDescricao,
    );
    if (sentTraduzida) {
      log('INFO', 'whatsapp_confirmation_sent', { phone, name, idioma });
    }
    return sentTraduzida;
  }

  const { eventDate, eventTime } = formatEventDateTime(event);

  const message = customMessage || buildLeadMeetingMessage(name, eventDate, eventTime);

  const linkTitle = 'Reunião Estratégica Individual — Bolsa Atleta USA';
  const linkDesc = `${eventDate} às ${eventTime}h — com Leandro Ribeiro`;

  const sent = await sendLinkMessage(phone, message, leadMeetLink || SITE_URL, linkTitle, linkDesc);
  if (sent) {
    log('INFO', 'whatsapp_confirmation_sent', { phone, name });
  }
  return sent;
};

// ─── Notificar CEO ────────────────────────────────────────────
// customMessage: texto custom já renderizado (null → builder hardcoded).
// Retorna true quando o Z-API confirmou o envio (usado no registro de run).
const notifyCeo = async (athleteName, guardianName, phone, email, event, customMessage) => {
  if (!CEO_WHATSAPP) return false;

  const meetLink = event.hangoutLink || event.htmlLink || '';
  const { eventDate, eventTime } = formatEventDateTime(event);

  const message = customMessage || buildCeoMeetingMessage(athleteName, guardianName, phone, email, eventDate, eventTime);

  const linkTitle = `Nova reunião — ${athleteName}`;
  const linkDesc = `${eventDate} às ${eventTime}h`;

  const sent = await sendLinkMessage(CEO_WHATSAPP, message, meetLink, linkTitle, linkDesc);
  if (sent) {
    log('INFO', 'ceo_notification_sent');
  }
  return sent;
};

// ─── Novo agendamento de quem remarcou pela confirmação de presença ───────
// Quadro do chatbot (18/12): "quem remarca deixa de receber as mensagens da
// reunião antiga, e a nova recebe a Reunião confirmada". O caminho normal só
// confirma a PRIMEIRA reunião (CAS em meeting_scheduled) — aqui é a segunda,
// disparada pelo resync quando o deal estava 'remarcada'. Mesmo texto, mesmo
// toggle (confirmacao_reuniao) e mesmo aviso ao CEO da primeira vez.
const confirmarReuniaoRemarcada = async (lead, event) => {
  if (!PRESENCA_ATIVA_NESTE_AMBIENTE) return false;
  const ativas = await fetchAtivas();
  if (ativas.confirmacao_reuniao === false) {
    log('WARN', 'confirmacao_reuniao_desativada_skip', { athlete: lead.athlete_name, remarcacao: true });
    return false;
  }
  await patchEventTitle(event, lead.athlete_name);
  const confirmPhone = extractPhoneFromEvent(event) || lead.guardian_whatsapp || lead.athlete_whatsapp;
  const confirmName = lead.guardian_name || lead.athlete_name;
  const mensagensCustom = await fetchMensagensCustom();
  const leadMeetLink = event.hangoutLink
    ? await criarLinkReuniaoPremium(lead.athlete_name, event.hangoutLink)
    : SITE_URL;
  const meetingVars = buildMeetingVars(lead, confirmName, confirmPhone, event, leadMeetLink);
  const idiomaLead = resolverIdioma(lead.idioma);
  const leadCustomMsg = temTraducao(idiomaLead)
    ? null
    : renderTemplate(mensagensCustom?.meeting_confirmed?.lead, meetingVars);
  const ceoCustomMsg = renderTemplate(mensagensCustom?.meeting_confirmed?.ceo, meetingVars);
  const leadSent = confirmPhone
    ? await sendConfirmationWhatsApp(confirmPhone, confirmName, event, leadCustomMsg, leadMeetLink, idiomaLead)
    : false;
  const ceoSent = await notifyCeo(
    lead.athlete_name, lead.guardian_name || lead.athlete_name, confirmPhone || 'N/A', lead.email, event, ceoCustomMsg,
  );
  log('INFO', 'confirmacao_pos_remarcacao', { eventId: event.id, leadSent, ceoSent });
  return leadSent;
};

// ─── Liberar o horário de quem confirmou a remarcação ─────────────
// Chamado pelo fluxo-engine (action=liberar, secret obrigatório). Só apaga o
// evento que o PRÓPRIO deal aponta, e só se ainda for futuro: um id qualquer
// vindo de fora nunca apaga a agenda do CEO. sendUpdates 'none': a família já
// recebeu a mensagem da remarcação no WhatsApp.
const RE_EVENT_ID = /^[a-zA-Z0-9_-]{5,1024}$/;
const RE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const liberarHorarioDoDeal = async (dealId, eventId) => {
  if (!PRESENCA_ATIVA_NESTE_AMBIENTE) return { liberado: false, motivo: 'fora_de_producao' };
  if (!RE_UUID.test(String(dealId || '')) || !RE_EVENT_ID.test(String(eventId || ''))) {
    return { liberado: false, motivo: 'parametros_invalidos' };
  }
  const url = `${SUPABASE_URL}/rest/v1/deals?id=eq.${dealId}&deleted_at=is.null` +
    '&select=id,google_calendar_event_id,reuniao_data&limit=1';
  const res = await httpRequest(url, {
    method: 'GET',
    headers: {
      'apikey': SUPABASE_SERVICE_KEY,
      'Authorization': `Bearer ${SUPABASE_SERVICE_KEY}`,
      'Accept-Profile': SUPABASE_SCHEMA,
    },
  });
  if (res.statusCode >= 400) throw new Error(`Supabase HTTP ${res.statusCode}`);
  const deal = (JSON.parse(res.body || '[]') || [])[0];
  if (!deal) return { liberado: false, motivo: 'deal_nao_encontrado' };
  if (deal.google_calendar_event_id !== eventId) return { liberado: false, motivo: 'evento_nao_confere' };
  if (!deal.reuniao_data || new Date(deal.reuniao_data).getTime() <= Date.now()) {
    return { liberado: false, motivo: 'reuniao_passou' };
  }
  try {
    await buildCalendarClient().events.delete({ calendarId: GOOGLE_CALENDAR_ID, eventId, sendUpdates: 'none' });
  } catch (err) {
    const status = err?.code || err?.response?.status;
    if (status === 404 || status === 410) return { liberado: true, motivo: 'ja_removido' };
    throw err;
  }
  log('INFO', 'horario_liberado', { dealId, eventId });
  return { liberado: true };
};

// ─── Âncora da automação de SISTEMA (aba Execuções de /automacoes) ─────────
// ID fixo semeado pela migration 20260709220205_automacoes_sistema_runs
// (guard de CI: tests/automacao-runs-sistema.test.js compara CF ↔ migration).
const RUN_CONFIRMACAO_REUNIAO_ID = 'a0000000-0000-4000-8000-000000000007';

// ─── Registrar execução em automacao_runs (observabilidade) ────────────────
// SEGURANÇA: runs de sistema nascem SEMPRE em estado TERMINAL (sucesso/erro,
// tentativas=1, proxima_tentativa_at=null) — a automation-engine NUNCA os
// executa (a fila dela só seleciona pendente/erro-com-retry/executando).
// Falha no registro JAMAIS afeta o fluxo principal (WARN e segue).
// PII: contexto/resultado sem telefone/e-mail — só o nome do atleta.
const registrarRunSistema = async ({ automacaoId, ok, lead = null, acoes = [] }) => {
  try {
    if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) return;
    const postData = JSON.stringify({
      automacao_id: automacaoId,
      status: ok ? 'sucesso' : 'erro',
      tentativas: 1,
      proxima_tentativa_at: null,
      executado_at: new Date().toISOString(),
      gatilho_origem_tabela: lead && lead.id ? 'form_submissions' : null,
      gatilho_origem_id: (lead && lead.id) || null,
      contexto: lead ? { athlete_name: lead.athlete_name || null } : {},
      resultado: { acoes },
    });
    const result = await httpRequest(`${SUPABASE_URL}/rest/v1/automacao_runs`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(postData),
        'apikey': SUPABASE_SERVICE_KEY,
        'Authorization': `Bearer ${SUPABASE_SERVICE_KEY}`,
        'Content-Profile': RUNS_SCHEMA,
        'Prefer': 'return=minimal',
      },
    }, postData);
    if (result.statusCode >= 400) {
      throw new Error(`POST automacao_runs ${result.statusCode}: ${(result.body || '').substring(0, 200)}`);
    }
  } catch (e) {
    log('WARN', 'run_sistema_fallback', { error: e.message });
  }
};

// ─── Sync Sheets ──────────────────────────────────────────────
const triggerSyncLeads = async (lead) => {
  if (!SYNC_LEADS_URL) return;

  const payload = JSON.stringify({ record: lead });
  const headers = {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(payload),
  };
  if (WEBHOOK_SECRET) headers['x-webhook-secret'] = WEBHOOK_SECRET;

  try {
    await httpRequest(SYNC_LEADS_URL, { method: 'POST', headers }, payload);
  } catch (err) {
    log('WARN', 'sync_leads_failed', { error: err.message });
  }
};

// ─── Cloud Function principal ─────────────────────────────────
// ─── Reconciliação: varre a janela e vincula o que ficou órfão ─
// Existe porque o push do Google é a ÚNICA entrada hoje e ele não tem
// segunda chance: o webhook lê `updatedMin` dos últimos 10 minutos, e
// uma notificação perdida (função fria, erro transitório, canal em
// renovação) some para sempre. Foi assim que uma reunião com lead
// QUENTE e aprovado ficou fora do CRM por 12 dias (12/08/2026).
//
// NÃO notifica ninguém: só vincula. Mandar WhatsApp de confirmação de
// uma reunião detectada com atraso — possivelmente já realizada — seria
// pior que o silêncio. A notificação continua sendo do webhook.
const reconciliarEventos = async (diasAtras = 3, diasFrente = 60) => {
  const timeMin = new Date(Date.now() - diasAtras * 86400000).toISOString();
  const timeMax = new Date(Date.now() + diasFrente * 86400000).toISOString();
  const events = await getEventsInWindow(timeMin, timeMax);

  const resumo = { total: events.length, vinculados: 0, ressincronizados: 0, sem_lead: 0, fora_do_pipeline: 0 };

  for (const event of events) {
    const emails = (event.attendees || []).map((a) => a.email?.toLowerCase()).filter(Boolean);
    const phone = extractPhoneFromEvent(event);
    if (emails.length === 0 && !phone) continue;

    let lead = null;
    try {
      lead = await matchLeadForEvent(emails, phone);
    } catch (err) {
      log('WARN', 'reconcile_match_error', { eventId: event.id, error: err.message });
      continue;
    }
    if (!lead) { resumo.sem_lead++; continue; }

    try {
      if (lead.meeting_scheduled) {
        // Já marcado: garante que o deal aponta para o evento certo
        // (remarcação muda o id, e a transcrição fica no evento novo).
        if (await resyncDealMeeting(lead.id, event, lead)) resumo.ressincronizados++;
        continue;
      }
      // CAS: se outra execução marcou no meio, não conta duas vezes.
      if (!(await markMeetingScheduled(lead.id))) continue;
      resumo.vinculados++;
      // Erro no move não pode pular o aviso: o CAS acima já marcou o lead, e
      // as próximas varreduras só fazem resync — a reunião ficaria invisível.
      let movido = null;
      try {
        movido = await moveDealToReuniao(lead.id, event);
      } catch (err) {
        log('WARN', 'reconcile_move_error', { eventId: event.id, error: err.message });
      }
      // T14: push perdido + lead fora do pipeline = o CEO não recebeu NADA
      // (nem o WhatsApp "Nova reunião"). Aviso só no sininho — interno.
      if (movido !== true && (await avisarReuniaoForaDoPipeline(lead, event, 'reconcile'))) {
        resumo.fora_do_pipeline++;
      }
      log('INFO', 'reconcile_linked', {
        eventId: event.id,
        athlete: lead.athlete_name,
        inicio: event.start?.dateTime || event.start?.date,
      });
    } catch (err) {
      // Um evento problemático não pode abortar a varredura inteira.
      log('WARN', 'reconcile_event_error', { eventId: event.id, error: err.message });
    }
  }

  log('INFO', 'reconcile_done', resumo);
  return resumo;
};

// ─── Agenda: eventos da janela + estado do vínculo (read-only) ──
// Consulta SEMPRE `public`, como as runs de observabilidade acima: quem
// consome isto é o Engine, e o Engine lê `public` em todos os ambientes
// (o schema `uat` só tem form_submissions vazio). Sem isto a tela em UAT
// mostraria "sem lead" em reunião que tem lead — verificado 12/08/2026.
// A ESCRITA (reconcile) segue em SUPABASE_SCHEMA: a CF de UAT não pode
// alterar produção.
const listarAgenda = async (desde, ate) => {
  const events = await getEventsInWindow(desde, ate);
  const itens = [];

  for (const event of events) {
    const base = resumirEvento(event);
    const emails = base.emails.map((e) => e.toLowerCase());
    let lead = null;
    try {
      lead = await matchLeadForEvent(emails, base.telefone, 'public');
    } catch (err) {
      // Falha ao consultar o lead não pode sumir com o evento da agenda:
      // melhor mostrá-lo como "sem vínculo" do que escondê-lo.
      log('WARN', 'agenda_match_error', { eventId: event.id, error: err.message });
    }
    // "Casa", lembretes e bloqueios de foco não são reunião de lead: entram
    // na agenda (é a agenda do CEO), mas não viram alerta pedindo vínculo.
    // Critério: tem convidado ALÉM do próprio CEO, ou telefone na descrição.
    const externos = base.emails.filter(
      (e) => e.toLowerCase() !== String(GOOGLE_CALENDAR_ID || '').toLowerCase(),
    );
    const pedeVinculo = externos.length > 0 || Boolean(base.telefone);

    itens.push({
      ...base,
      pedeVinculo,
      leadId: lead?.id ?? null,
      athleteName: lead?.athlete_name ?? null,
      guardianName: lead?.guardian_name ?? null,
      classificacao: lead?.qualification_classification ?? null,
      meetingScheduled: lead?.meeting_scheduled ?? false,
    });
  }
  return itens;
};

functions.http('calendarWebhook', async (req, res) => {
  res.set('Access-Control-Allow-Origin', '*');
  if (req.method === 'OPTIONS') return res.status(204).send('');

  const startTime = Date.now();

  // ─── Modos chamados por nós (Engine e Cloud Scheduler) ───
  // Ficam ANTES da lógica de push: o Google não manda `action`, então
  // o caminho do webhook segue idêntico ao que já roda em produção.
  const action = req.query?.action || req.body?.action;
  if (action === 'reconcile' || action === 'agenda') {
    // fail-closed: secret ausente = ninguém entra. Com `&&` (fail-open),
    // esquecer a env var abriria a varredura e a agenda para qualquer um.
    if (!WEBHOOK_SECRET || req.headers['x-webhook-secret'] !== WEBHOOK_SECRET) {
      log('WARN', 'unauthorized', { action });
      return res.status(401).send({ success: false, error: 'unauthorized' });
    }
    try {
      if (action === 'reconcile') {
        const resumo = await reconciliarEventos(
          Number(req.query?.diasAtras ?? req.body?.diasAtras ?? 3),
          Number(req.query?.diasFrente ?? req.body?.diasFrente ?? 60),
        );
        return res.status(200).send({ success: true, action, ...resumo });
      }
      const desde = req.query?.desde || req.body?.desde;
      const ate = req.query?.ate || req.body?.ate;
      if (!desde || !ate) {
        return res.status(400).send({ success: false, error: 'desde e ate são obrigatórios' });
      }
      const itens = await listarAgenda(desde, ate);
      return res.status(200).send({ success: true, action, total: itens.length, eventos: itens });
    } catch (err) {
      log('ERROR', `${action}_failed`, { error: err.message });
      return res.status(500).send({ success: false, error: err.message });
    }
  }
  // Confirmação de presença: libera o horário de quem remarcou (fluxo-engine).
  if (action === 'liberar') {
    if (!WEBHOOK_SECRET || req.headers['x-webhook-secret'] !== WEBHOOK_SECRET) {
      log('WARN', 'unauthorized', { action });
      return res.status(401).send({ success: false, error: 'unauthorized' });
    }
    try {
      const r = await liberarHorarioDoDeal(req.body?.deal_id, req.body?.event_id);
      return res.status(200).send({ success: true, action, ...r });
    } catch (err) {
      log('ERROR', 'liberar_failed', { error: err.message });
      return res.status(500).send({ success: false, error: err.message });
    }
  }

  // Google Push Notification headers
  const channelId = req.headers['x-goog-channel-id'];
  const resourceState = req.headers['x-goog-resource-state'];

  log('INFO', 'webhook_received', { channelId, resourceState, method: req.method });

  // Validação do webhook (sync = verificação inicial do Google)
  if (resourceState === 'sync') {
    log('INFO', 'webhook_sync_verified');
    return res.status(200).send({ success: true, action: 'sync_verified' });
  }

  // Só processa quando há mudança real (exists = criado/atualizado)
  if (resourceState !== 'exists') {
    return res.status(200).send({ success: true, action: 'ignored', resourceState });
  }

  try {
    // Buscar eventos criados/modificados nos últimos 10 minutos
    const events = await getRecentEvents(10);

    log('INFO', 'events_fetched', { count: events.length });

    let processed = 0;

    for (const event of events) {
      const eventStart = event.start?.dateTime || event.start?.date;
      const isFuture = eventStart && new Date(eventStart) > new Date();
      const updatedRecently = event.updated && (Date.now() - new Date(event.updated).getTime()) < 10 * 60 * 1000;

      // Extrair email e telefone do evento
      const attendeeEmails = (event.attendees || [])
        .map(a => a.email?.toLowerCase())
        .filter(Boolean);
      const phone = extractPhoneFromEvent(event);

      log('INFO', 'event_check', {
        summary: (event.summary || '').substring(0, 50),
        eventStart,
        isFuture,
        updatedRecently,
        attendees: attendeeEmails,
        phone,
        updated: event.updated,
      });

      // Só processar eventos futuros ou recém-criados
      if (!isFuture && !updatedRecently) continue;

      if (attendeeEmails.length === 0 && !phone) continue;

      const lead = await matchLeadForEvent(attendeeEmails, phone);

      if (!lead) {
        log('INFO', 'no_matching_lead', {
          eventId: event.id,
          emails: attendeeEmails,
          phone,
          summary: event.summary,
        });
        continue;
      }

      // Já foi marcado? Não re-notifica, mas RESSINCRONIZA o evento do deal:
      // se o lead remarcou, o deal precisa apontar para o evento novo (onde a
      // transcrição fica anexada). Silencioso e à prova de falha.
      if (lead.meeting_scheduled) {
        try {
          const resynced = await resyncDealMeeting(lead.id, event, lead);
          log('INFO', resynced ? 'deal_meeting_resynced' : 'already_scheduled', {
            email: lead.email,
            eventId: event.id,
          });
        } catch (err) {
          log('WARN', 'deal_resync_error', { error: err.message, eventId: event.id });
        }
        continue;
      }

      log('INFO', 'lead_matched', {
        email: lead.email,
        athlete: lead.athlete_name,
        eventId: event.id,
      });

      // 1. Marcar reunião no Supabase (CAS atômico)
      // Só procede com WhatsApp/CEO/Sheets se ESTA instância foi quem
      // marcou de fato. Caso contrário, outra notificação concorrente
      // (ou anterior) já processou — evita confirmação duplicada.
      const marked = await markMeetingScheduled(lead.id);
      if (!marked) {
        log('INFO', 'meeting_already_marked_skip', {
          email: lead.email,
          eventId: event.id,
          reason: 'CAS perdido — outra notificação já marcou meeting_scheduled=true',
        });
        continue;
      }

      // 2. Mover deal no pipeline
      // movido: true = foi para reuniao_marcada; false = sem deal em
      // lead/contato_feito (pode estar FORA do pipeline — ver 4b); null = erro.
      let movido = null;
      try {
        movido = await moveDealToReuniao(lead.id, event);
        log('INFO', movido ? 'deal_moved' : 'no_deal_found', { leadId: lead.id });
      } catch (err) {
        log('WARN', 'deal_move_error', { error: err.message });
      }

      // 2b. Nome do atleta no título do evento (fail-safe, não-crítico)
      await patchEventTitle(event, lead.athlete_name);

      // 3. Enviar WhatsApp de confirmação para o lead
      const confirmPhone = phone || lead.guardian_whatsapp || lead.athlete_whatsapp;
      const confirmName = lead.guardian_name || lead.athlete_name;

      // Toggle on/off em /automacoes (ausente = ativo). Gate SÓ nas
      // notificações — a detecção da reunião, o meeting_scheduled, o move do
      // deal e o sync Sheets acima/abaixo NUNCA são desativados (funil).
      const ativas = await fetchAtivas();
      if (ativas.confirmacao_reuniao === false) {
        log('WARN', 'confirmacao_reuniao_desativada_skip', { athlete: lead.athlete_name });
      } else {
        // Textos custom editáveis (meeting_confirmed) — buscados só quando um
        // lead vai de fato receber a confirmação. Falha/ausência → builders.
        const mensagensCustom = await fetchMensagensCustom();
        // Link premium de marca p/ o LEAD (bolsaatletausa.com/meet-strategy-<nome>);
        // sem Meet no evento → home da marca (nunca o htmlLink do Calendar).
        const leadMeetLink = event.hangoutLink
          ? await criarLinkReuniaoPremium(lead.athlete_name, event.hangoutLink)
          : SITE_URL;
        const meetingVars = buildMeetingVars(lead, confirmName, confirmPhone, event, leadMeetLink);
        // Idioma do formulário: o texto editável (meeting_confirmed.lead) é o
        // PT do /automacoes — lead EN/ES recebe o texto aprovado do idioma.
        // A notificação ao CEO é interna: sempre PT.
        const idiomaLead = resolverIdioma(lead.idioma);
        const leadCustomMsg = temTraducao(idiomaLead)
          ? null
          : renderTemplate(mensagensCustom?.meeting_confirmed?.lead, meetingVars);
        const ceoCustomMsg = renderTemplate(mensagensCustom?.meeting_confirmed?.ceo, meetingVars);

        let leadSent = false;
        if (confirmPhone) {
          leadSent = await sendConfirmationWhatsApp(
            confirmPhone, confirmName, event, leadCustomMsg, leadMeetLink, idiomaLead,
          );
        }

        // 4. Notificar CEO
        const ceoSent = await notifyCeo(
          lead.athlete_name,
          lead.guardian_name || lead.athlete_name,
          confirmPhone || 'N/A',
          lead.email,
          event,
          ceoCustomMsg,
        );

        // Registro em automacao_runs (aba Execuções) — estado TERMINAL, após
        // as notificações. Toggle desligado (skip acima) NÃO registra.
        // PII: detalhe sem telefone/e-mail — só rótulos das notificações.
        const acoesRun = [];
        if (confirmPhone) {
          acoesRun.push({
            tipo: 'confirmacao_reuniao',
            status: leadSent ? 'ok' : 'falha',
            detalhe: 'WhatsApp de confirmação ao lead',
          });
        }
        if (CEO_WHATSAPP) {
          acoesRun.push({
            tipo: 'confirmacao_reuniao',
            status: ceoSent ? 'ok' : 'falha',
            detalhe: 'Notificação de reunião ao CEO',
          });
        }
        await registrarRunSistema({
          automacaoId: RUN_CONFIRMACAO_REUNIAO_ID,
          ok: acoesRun.every((a) => a.status === 'ok'),
          lead,
          acoes: acoesRun,
        });
      }

      // 4b. Lead fora do pipeline → aviso in-app ao CEO/CTO (T14). Fica DEPOIS
      //     da confirmação (nunca atrasa o WhatsApp do lead) e FORA do toggle
      //     confirmacao_reuniao (é visibilidade interna, não mensagem). Nunca
      //     cria deal, nunca muda classe/aprovação, nunca escreve ao lead.
      if (movido !== true) {
        await avisarReuniaoForaDoPipeline(lead, event, 'webhook');
      }

      // 5. Sync Sheets
      await triggerSyncLeads({
        ...lead,
        meeting_scheduled: true,
        meeting_scheduled_at: new Date().toISOString(),
      });

      processed++;
    }

    const durationMs = Date.now() - startTime;
    log('INFO', 'webhook_complete', { processed, durationMs });

    return res.status(200).send({
      success: true,
      processed,
      durationMs,
    });
  } catch (error) {
    log('ERROR', 'webhook_error', { error: error.message });
    return res.status(500).send({ success: false, error: error.message });
  }
});
