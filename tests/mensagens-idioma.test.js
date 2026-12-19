'use strict';

// ════════════════════════════════════════════════════════════════════════
// GUARD — mensagens pós-formulário no idioma da família (PT/EN/ES)
// ════════════════════════════════════════════════════════════════════════
//
// Decisão do CEO (quadro do fluxo de boas-vindas, 09/12/2026): quem preenche
// o formulário em /en ou /es recebe no próprio idioma o e-mail "Candidatura
// recebida", o WhatsApp inicial, os follow-ups 1 e 2 (responsável e atleta)
// e a "reunião confirmada". Antes, tudo saía em PT para todo mundo.
//
// Invariantes travados aqui:
//   1. O formulário grava o locale ATIVO em form_submissions.idioma (nunca a
//      landing_url) e normaliza para a whitelist do CHECK da coluna.
//   2. Idioma nulo/desconhecido e templates sem tradução = PT (fallback).
//   3. PT segue byte a byte pelo caminho histórico (builders + textos
//      editáveis do /automacoes, que são PT e nunca vão para lead EN/ES).
//   4. EN/ES usam a marca "BAU Global"; PT segue "Bolsa Atleta USA".
//   5. Mensagens internas (CEO/equipe) continuam em PT.
//   6. A migration só adiciona a coluna: não toca linha nenhuma (nenhuma
//      mensagem nova para lead existente) e não mexe em scheduler.
//
// Os núcleos de idioma (functions/*/idioma.js) são EXECUTADOS; os handlers
// (index.js) e o formulário são checados por fonte (zero dependências).
// Execução local:  node --test tests/
// ════════════════════════════════════════════════════════════════════════

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const raiz = path.join(__dirname, '..');
const ler = (rel) => fs.readFileSync(path.join(raiz, rel), 'utf8');

const whatsapp = require('../functions/send-whatsapp/idioma.js');
const email = require('../functions/send-messages/idioma.js');
const reuniao = require('../functions/calendar-webhook/idioma.js');

/** Fonte sem comentários (mesma estratégia dos demais guards). */
const semComentarios = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n')
  .filter((linha) => !linha.trim().startsWith('//'))
  .join('\n');

const NOMES = { atleta: 'Lucas Andrade', responsavel: 'Marina Andrade' };
const AGENDA = 'https://bolsaatletausa.com/l/a1b2c3d';
const IDIOMAS_TRADUZIDOS = ['en', 'es'];
const TEMPLATES = ['initial', 'followup_1', 'followup_2'];
const DESTINATARIOS = ['atleta', 'responsavel'];

// ─── 1. Resolução do idioma (com fallback PT) ──────────────────────────
const CASOS_IDIOMA = [
  ['pt', 'pt'], ['en', 'en'], ['es', 'es'],
  ['EN', 'en'], [' es ', 'es'], ['en-US', 'en'], ['es_AR', 'es'], ['pt-BR', 'pt'],
  [null, 'pt'], [undefined, 'pt'], ['', 'pt'], ['fr', 'pt'], ['english', 'pt'], [123, 'pt'], [{}, 'pt'],
];

test('resolverIdioma: pt/en/es reconhecidos; nulo ou desconhecido cai em PT', () => {
  for (const [entrada, esperado] of CASOS_IDIOMA) {
    assert.equal(whatsapp.resolverIdioma(entrada), esperado, `send-whatsapp: ${JSON.stringify(entrada)}`);
  }
});

test('resolverIdioma: os 3 espelhos (send-whatsapp, send-messages, calendar-webhook) decidem igual', () => {
  for (const [entrada] of CASOS_IDIOMA) {
    const esperado = whatsapp.resolverIdioma(entrada);
    assert.equal(email.resolverIdioma(entrada), esperado, `send-messages diverge em ${JSON.stringify(entrada)}`);
    assert.equal(reuniao.resolverIdioma(entrada), esperado, `calendar-webhook diverge em ${JSON.stringify(entrada)}`);
  }
  assert.deepEqual([...email.IDIOMAS], [...whatsapp.IDIOMAS]);
  assert.deepEqual([...reuniao.IDIOMAS], [...whatsapp.IDIOMAS]);
});

// ─── 2. WhatsApp: inicial + follow-ups 1 e 2 ───────────────────────────
const montarWhatsapp = (idioma, messageType, destinatario, nomes = NOMES) =>
  whatsapp.montarMensagemTraduzida({ idioma, messageType, destinatario, nomes, agendaUrl: AGENDA });

test('WhatsApp EN/ES: os 12 textos existem, com nomes e link preenchidos e marca BAU Global', () => {
  for (const idioma of IDIOMAS_TRADUZIDOS) {
    for (const messageType of TEMPLATES) {
      for (const destinatario of DESTINATARIOS) {
        const rotulo = `${idioma}/${messageType}/${destinatario}`;
        const msg = montarWhatsapp(idioma, messageType, destinatario);
        assert.ok(msg && msg.trim().length > 50, `${rotulo}: mensagem vazia`);
        assert.ok(!/\{[a-z_]+\}/.test(msg), `${rotulo}: placeholder sem preencher`);
        assert.ok(msg.includes(NOMES.atleta), `${rotulo}: falta o nome do atleta`);
        assert.ok(!msg.includes('Bolsa Atleta USA'), `${rotulo}: marca PT em mensagem ${idioma}`);
        if (destinatario === 'responsavel') {
          assert.ok(msg.includes(NOMES.responsavel), `${rotulo}: falta o nome do responsável`);
          assert.ok(msg.includes(AGENDA), `${rotulo}: falta o link da agenda`);
        } else {
          assert.ok(!msg.includes(AGENDA), `${rotulo}: o atleta não recebe o link (vai ao responsável)`);
        }
      }
    }
  }
});

test('WhatsApp EN: textos aprovados (termos, marca e marcação do WhatsApp)', () => {
  const inicial = montarWhatsapp('en', 'initial', 'responsavel');
  assert.ok(inicial.startsWith('Hello, *Marina Andrade*.\n\nThis is *BAU Global*.'));
  assert.ok(inicial.includes('The next step is an *Individual Strategic Meeting* with *Leandro Ribeiro*.'));
  assert.ok(inicial.includes('*Smart Sports Education®*'));
  assert.ok(inicial.includes(`📅 *Schedule the Strategic Meeting:*\n${AGENDA}`));
  assert.ok(inicial.endsWith('⏳ _This stage is reserved for a limited time, according to the current cycle._'));
  assert.ok(!inicial.includes('**'), 'negrito do quadro (**) tem de virar * do WhatsApp');

  assert.ok(montarWhatsapp('en', 'initial', 'atleta')
    .includes('The next step is an *Individual Strategic Meeting* with the founder of BAU Global.'));
  assert.ok(montarWhatsapp('en', 'followup_1', 'responsavel')
    .includes(`📅 *Secure your meeting now:*\n${AGENDA}`));
  assert.ok(montarWhatsapp('en', 'followup_1', 'atleta').endsWith("_Don't miss this window of opportunity._"));
  assert.ok(montarWhatsapp('en', 'followup_2', 'responsavel')
    .includes("*Lucas Andrade*'s profile has been selected, but the Individual Strategic Meeting is still pending."));
  assert.equal(montarWhatsapp('en', 'followup_2', 'atleta'),
    '*Lucas Andrade*,\n\nThis is the last step before the selection cycle closes.\n\n' +
    'Your parent or guardian has not confirmed the Strategic Meeting yet.\n\n' +
    '_Ask them to schedule it as soon as possible._');
});

test('WhatsApp ES: textos aprovados (termos, marca e marcação do WhatsApp)', () => {
  const inicial = montarWhatsapp('es', 'initial', 'responsavel');
  assert.ok(inicial.startsWith('Hola, *Marina Andrade*.\n\nTe escribimos de *BAU Global*.'));
  assert.ok(inicial.includes('El próximo paso es una *Reunión Estratégica Individual* con *Leandro Ribeiro*.'));
  assert.ok(inicial.includes('*Educación Deportiva Inteligente®*'));
  assert.ok(inicial.includes(`📅 *Agenda la Reunión Estratégica:*\n${AGENDA}`));
  assert.ok(!inicial.includes('**'));

  assert.ok(montarWhatsapp('es', 'initial', 'atleta')
    .includes('El próximo paso es una *Reunión Estratégica Individual* con el fundador de BAU Global.'));
  assert.ok(montarWhatsapp('es', 'followup_1', 'responsavel')
    .includes(`📅 *Asegura la reunión ahora:*\n${AGENDA}`));
  assert.ok(montarWhatsapp('es', 'followup_1', 'atleta').endsWith('_No pierdas esta ventana de oportunidad._'));
  assert.ok(montarWhatsapp('es', 'followup_2', 'responsavel')
    .includes('Si no logras encajar un horario, solo avísanos: estamos aquí para facilitarlo.'));
  assert.equal(montarWhatsapp('es', 'followup_2', 'atleta'),
    '*Lucas Andrade*,\n\nÚltima etapa antes del cierre del ciclo de selección.\n\n' +
    'Tu padre, madre o tutor aún no ha confirmado la Reunión Estratégica.\n\n' +
    '_Pídele que la agende lo antes posible._');
});

test('WhatsApp: PT, idioma desconhecido e templates sem tradução devolvem null (caminho PT de sempre)', () => {
  for (const messageType of TEMPLATES) {
    for (const destinatario of DESTINATARIOS) {
      assert.equal(montarWhatsapp('pt', messageType, destinatario), null);
      assert.equal(montarWhatsapp(whatsapp.resolverIdioma('fr'), messageType, destinatario), null);
      assert.equal(montarWhatsapp(whatsapp.resolverIdioma(null), messageType, destinatario), null);
    }
  }
  for (const semTraducao of ['early_potential', 'late_timing', 'scheduled_return', 'reactivation', 'meeting_confirmed']) {
    for (const idioma of IDIOMAS_TRADUZIDOS) {
      assert.equal(whatsapp.temTraducao(idioma, semTraducao), false, `${idioma}/${semTraducao}`);
      assert.equal(montarWhatsapp(idioma, semTraducao, 'responsavel'), null);
    }
  }
  assert.deepEqual([...whatsapp.TEMPLATES_TRADUZIDOS], TEMPLATES);
});

test('WhatsApp: nome digitado com "$&" não é interpretado (interpolação por split/join)', () => {
  const msg = montarWhatsapp('en', 'initial', 'responsavel', { atleta: 'A$&B', responsavel: '$1 $$' });
  assert.ok(msg.includes('*A$&B*'));
  assert.ok(msg.startsWith('Hello, *$1 $$*.'));
});

test('WhatsApp: nome ausente usa o padrão do idioma (nunca placeholder cru)', () => {
  const en = montarWhatsapp('en', 'initial', 'responsavel', { atleta: '', responsavel: '' });
  assert.ok(en.startsWith('Hello, *Parent/Guardian*.'));
  assert.ok(en.includes("*your child*'s profile"));
  assert.ok(montarWhatsapp('es', 'followup_1', 'atleta', { atleta: '', responsavel: '' }).startsWith('*Atleta*,'));
});

test('WhatsApp: card do link de agendamento no idioma', () => {
  assert.equal(whatsapp.CARD_AGENDA.en.titulo, 'Individual Strategic Meeting - Leandro Ribeiro');
  assert.equal(whatsapp.CARD_AGENDA.es.titulo, 'Reunión Estratégica Individual - Leandro Ribeiro');
  for (const idioma of IDIOMAS_TRADUZIDOS) {
    assert.ok(whatsapp.CARD_AGENDA[idioma].descricao.includes('BAU Global'));
  }
});

// ─── 3. E-mail "Candidatura recebida" ──────────────────────────────────
const LOGO = 'https://exemplo.supabase.co/logo.jpg';

test('E-mail EN/ES: assunto, textos aprovados, marca BAU Global e site no idioma', () => {
  const en = email.montarEmailCandidatura({ idioma: 'en', nome: 'Lucas Andrade', tipo: 'guardian', logoUrl: LOGO, ano: 2026 });
  assert.equal(en.subject, 'Application Received - BAU Global');
  assert.ok(en.html.includes('<html lang="en">'));
  assert.ok(en.html.includes('Application Received: Lucas Andrade'));
  assert.ok(en.html.includes('Application Confirmed'));
  assert.ok(en.html.includes('We confirm that we have received your information.'));
  assert.ok(en.html.includes('within 48 business hours'), 'o prazo de 48h continua igual ao PT');
  assert.ok(en.html.includes('href="https://bolsaatletausa.com/en"'));
  assert.ok(en.html.includes('Visit our website'));
  assert.ok(en.html.includes('&copy; 2026 BAU Global. All rights reserved.'));
  assert.ok(en.html.includes(`src="${LOGO}"`));
  assert.ok(!en.html.includes('Bolsa Atleta USA'));

  const es = email.montarEmailCandidatura({ idioma: 'es', nome: 'Lucas Andrade', tipo: 'athlete', logoUrl: LOGO, ano: 2026 });
  assert.equal(es.subject, 'Candidatura Recibida - BAU Global');
  assert.ok(es.html.includes('<html lang="es">'));
  assert.ok(es.html.includes('Candidatura Recibida, Lucas Andrade'), 'versão do atleta: título com vírgula, como no PT');
  assert.ok(es.html.includes('Confirmamos la recepción de tu información.'));
  assert.ok(es.html.includes('hasta 48 horas hábiles'));
  assert.ok(es.html.includes('href="https://bolsaatletausa.com/es"'));
  assert.ok(es.html.includes('Visitar nuestro sitio'));
  assert.ok(!es.html.includes('Bolsa Atleta USA'));
});

test('E-mail: nome do atleta é escapado (XSS) e PT/desconhecido devolve null', () => {
  const html = email.montarEmailCandidatura({
    idioma: 'en', nome: '<script>x</script>', tipo: 'guardian', logoUrl: LOGO, ano: 2026,
  }).html;
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;'));
  for (const idioma of ['pt', email.resolverIdioma(null), email.resolverIdioma('de')]) {
    assert.equal(email.montarEmailCandidatura({ idioma, nome: 'X', tipo: 'guardian', logoUrl: LOGO }), null);
  }
});

// ─── 4. "Reunião confirmada" (WhatsApp à família) ──────────────────────
// 18/12/2026 17:00 UTC = 14:00 em Brasília (GMT-3).
const REUNIAO_ISO = '2026-12-18T17:00:00.000Z';

test('Reunião confirmada EN: texto aprovado, data/hora em inglês e fuso GMT-3 explícito', () => {
  const r = reuniao.montarConfirmacaoReuniao({ idioma: 'en', nome: 'Marina Andrade', dateTime: REUNIAO_ISO });
  assert.equal(r.mensagem,
    '✅ *Individual Strategic Meeting confirmed!*\n\nHello, *Marina Andrade*!\n\n' +
    'Your meeting with *Leandro Ribeiro* is confirmed.\n\n' +
    '📅 *Date:* Friday, December 18, 2026\n🕐 *Time:* 2:00 PM (Brasília time, GMT-3)\n\n' +
    '_We recommend joining 5 minutes before the scheduled time._\n\nSee you soon!\n*BAU Global*');
  assert.equal(r.cardTitulo, 'Individual Strategic Meeting — BAU Global');
  assert.equal(r.cardDescricao, 'Friday, December 18, 2026 at 2:00 PM — with Leandro Ribeiro');
});

test('Reunião confirmada ES: texto aprobado, fecha/hora en español y huso GMT-3 explícito', () => {
  const r = reuniao.montarConfirmacaoReuniao({ idioma: 'es', nome: 'Marina Andrade', dateTime: REUNIAO_ISO });
  assert.equal(r.mensagem,
    '✅ *¡Reunión Estratégica Individual confirmada!*\n\n¡Hola, *Marina Andrade*!\n\n' +
    'Tu reunión con *Leandro Ribeiro* está confirmada.\n\n' +
    '📅 *Fecha:* viernes, 18 de diciembre de 2026\n🕐 *Hora:* 14:00 (hora de Brasilia, GMT-3)\n\n' +
    '_Te recomendamos entrar 5 minutos antes del horario agendado._\n\n¡Nos vemos pronto!\n*BAU Global*');
  assert.equal(r.cardTitulo, 'Reunión Estratégica Individual — BAU Global');
});

test('Reunião confirmada: PT/desconhecido devolve null; evento sem horário não quebra', () => {
  for (const idioma of ['pt', reuniao.resolverIdioma(undefined), reuniao.resolverIdioma('it')]) {
    assert.equal(reuniao.montarConfirmacaoReuniao({ idioma, nome: 'X', dateTime: REUNIAO_ISO }), null);
  }
  const semHora = reuniao.montarConfirmacaoReuniao({ idioma: 'en', nome: '', dateTime: undefined });
  assert.ok(semHora.mensagem.includes('*Date:* Date to be confirmed'));
  assert.ok(semHora.mensagem.includes('Hello, *Parent/Guardian*!'));
  assert.ok(!/\{[a-z_]+\}/.test(semHora.mensagem));
});

// ─── 5. Ligações nos handlers (fonte) ──────────────────────────────────
test('send-whatsapp: escolhe pelo idioma do lead e não aplica texto PT editável a lead EN/ES', () => {
  const src = semComentarios(ler('functions/send-whatsapp/index.js'));
  assert.ok(src.includes("require('./idioma')"));
  assert.ok(src.includes('resolverIdioma(data.idioma)'), 'o idioma vem da linha do lead (form_submissions.idioma)');
  assert.ok(src.includes('traduzido ? null : await fetchMensagensCustom()'),
    'os textos editáveis do /automacoes são PT: lead EN/ES não pode recebê-los');
  assert.ok(src.includes("(traduzido && mensagemTraduzida('atleta')) || athleteCustom || ("));
  assert.ok(src.includes("(traduzido && mensagemTraduzida('responsavel')) || guardianCustom || ("));
  assert.equal((src.match(/cardAgenda\.titulo,/g) || []).length, 2, 'os 2 envios com card usam o card do idioma');
});

test('send-messages: só o "Candidatura recebida" muda de idioma; e-mail interno segue PT', () => {
  const src = semComentarios(ler('functions/send-messages/index.js'));
  assert.ok(src.includes('require("./idioma")'));
  assert.ok(src.includes('resolverIdioma(data.idioma)'));
  assert.ok(src.includes('montarEmailCandidatura({'));
  assert.ok(src.includes('if (emailTraduzido) return emailTraduzido;'));
  assert.ok(src.includes('html: getHtmlTemplate(data.athlete_name, recipientType)'), 'PT continua sendo o fallback');
  assert.ok(src.includes('getInternalTemplate(data)'), 'o e-mail interno continua o mesmo (PT)');
  assert.ok(!/getInternalTemplate\([^)]*idioma/.test(src));
});

test('calendar-webhook: confirmação à família no idioma; aviso ao CEO segue PT', () => {
  const src = semComentarios(ler('functions/calendar-webhook/index.js'));
  assert.ok(src.includes("require('./idioma')"));
  assert.ok(src.includes('resolverIdioma(lead.idioma)'));
  assert.ok(/temTraducao\(idiomaLead\)\s*\?\s*null\s*:\s*renderTemplate\(mensagensCustom\?\.meeting_confirmed\?\.lead/.test(src),
    'o texto editável meeting_confirmed.lead é PT: lead EN/ES não pode recebê-lo');
  assert.ok(src.includes('renderTemplate(mensagensCustom?.meeting_confirmed?.ceo, meetingVars)'));
  const notifyCeo = src.match(/const notifyCeo[\s\S]*?\n};/);
  assert.ok(notifyCeo && !notifyCeo[0].includes('idioma'), 'notificação ao CEO é interna: sempre PT');
});

test('o idioma chega aos handlers: quem busca o lead repassa a linha inteira', () => {
  for (const arquivo of [
    'functions/process-pending-whatsapp/index.js',
    'functions/process-followup-whatsapp/index.js',
    'functions/calendar-webhook/index.js',
  ]) {
    const src = semComentarios(ler(arquivo));
    // Só as LEITURAS (têm select=); as demais URLs são PATCH de marcação.
    const buscas = (src.match(/rest\/v1\/form_submissions\?[^`]*`/g) || []).filter((u) => u.includes('select='));
    assert.ok(buscas.length > 0, `${arquivo}: busca de form_submissions não encontrada`);
    for (const busca of buscas) {
      assert.ok(busca.includes('select=*') || busca.includes('idioma'),
        `${arquivo}: a busca do lead precisa trazer a coluna idioma (select=* ou explícita): ${busca}`);
    }
  }
});

// ─── 6. Formulário + migration ─────────────────────────────────────────
test('formulário grava o locale ATIVO (nunca a landing_url) com a whitelist do CHECK', () => {
  const form = ler('apps/web/src/components/forms/FormsPage.tsx');
  assert.ok(form.includes('idioma: idiomaDoFormulario(lang)'), 'o submit grava o idioma ativo');
  assert.ok(/const \{[^}]*\blang\b[^}]*\} = useLanguage\(\)/.test(form), 'lang vem do locale ativo (useLanguage)');
  assert.ok(!/idioma:[^\n]*landing/i.test(form), 'idioma não pode ser derivado da landing_url (1ª página da sessão)');
  assert.ok(/CAMPOS_OPCIONAIS_SCHEMA = \[[^\]]*"idioma"/.test(form),
    'coluna ausente no schema não pode derrubar o cadastro do lead');

  const helper = ler('apps/web/src/lib/forms/idioma.ts');
  assert.ok(helper.includes('export const IDIOMAS_FORMULARIO = ["pt", "en", "es"] as const;'));
  assert.ok(helper.includes(': "pt";'), 'locale fora da whitelist vira pt');
});

test('migration: coluna aditiva nos 3 schemas, default pt, CHECK = idiomas das CFs, sem tocar linhas', () => {
  const dir = path.join(raiz, 'supabase', 'migrations');
  const nome = fs.readdirSync(dir).find((f) => f.endsWith('_form_submissions_idioma.sql'));
  assert.ok(nome, 'migration da coluna idioma sumiu');
  const sql = fs.readFileSync(path.join(dir, nome), 'utf8');
  const executavel = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');

  assert.ok(executavel.includes('ALTER TABLE public.form_submissions'));
  assert.ok(executavel.includes("to_regclass('uat.form_submissions')"));
  assert.ok(executavel.includes("to_regclass('dev.form_submissions')"));
  assert.equal((executavel.match(/ADD COLUMN IF NOT EXISTS idioma text DEFAULT '{1,2}pt'{1,2}/g) || []).length, 3);
  assert.equal((executavel.match(/CHECK \(idioma IN \('{1,2}pt'{1,2}, '{1,2}en'{1,2}, '{1,2}es'{1,2}\)\)/g) || []).length, 3,
    'o CHECK tem de aceitar exatamente pt/en/es nos 3 schemas');
  assert.deepEqual([...whatsapp.IDIOMAS], ['pt', 'en', 'es']);
  assert.ok(!/(?<!IS )NOT NULL/i.test(executavel), 'nullable: o cadastro nunca falha por causa do idioma');
  assert.ok(!/\b(UPDATE|INSERT|DELETE)\b/i.test(executavel),
    'a migration não toca linhas: nenhum lead existente muda de estado nem recebe mensagem');
});
