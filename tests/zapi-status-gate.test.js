'use strict';

// ════════════════════════════════════════════════════════════════════════
// GUARD DE INVARIANTE — Gate de conexão Z-API antes do CAS
// ════════════════════════════════════════════════════════════════════════
//
// Incidente 13/11 → 08/12/2026: a assinatura da Z-API de PRD venceu e a
// instância passou a responder "you must subscribe to this instance again".
// process-pending-whatsapp e process-followup-whatsapp seguiram rodando de
// hora em hora e marcando whatsapp_sent_at / followup_*_sent_at (o CAS marca
// ANTES de enviar; a falha também marca). 74 envios registrados sem entrega,
// 22 leads aprovados sem a mensagem inicial, todos invisíveis porque a fila
// parecia vazia. O monitor alertou 96 vezes e ninguém agiu.
//
// Invariantes travados aqui:
//   1. Os dois schedulers consultam o estado REAL da Z-API (send-whatsapp
//      GET ?action=status) ANTES de qualquer CAS e abortam o tick se
//      connected !== true || smartphoneConnected !== true — FAIL-CLOSED:
//      erro, timeout, HTTP ≠ 200 ou resposta ilegível = desconectada.
//   2. Se a Z-API cair no meio do tick, o laço para: recusa CONFIRMADA
//      (503 + zapi_indisponivel = nada entregue) desfaz o CAS do lead pelo
//      MESMO timestamp e o devolve à fila; 5xx/exceção (ambíguo) mantém o CAS
//      daquele lead mas não marca os seguintes.
//   3. send-whatsapp devolve 503 quando a Z-API recusa de forma DEFINITIVA
//      (assinatura/conexão, 401/403) e nada foi entregue. 5xx da Z-API é
//      ambíguo e continua falha comum.
//   4. automation-engine: com a Z-API fora, runs de automações com WhatsApp
//      nem entram na fila (sem claim, sem tentativa, sem CAS de lead, sem
//      tomar as vagas dos demais runs); recusa confirmada no meio do tick =
//      erro definitivo SEM retry (o retry repetiria as outras ações do run).
//
// As funções críticas são EXTRAÍDAS do código real e executadas com
// respostas simuladas (nenhuma chamada de rede, nenhum envio).
//
// Execução local:  node --test tests/*.test.js
// ════════════════════════════════════════════════════════════════════════

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const FUNCTIONS_DIR = path.join(__dirname, '..', 'functions');
const SCHEDULERS = ['process-pending-whatsapp', 'process-followup-whatsapp'];
const CONSUMIDORES_GATE = [...SCHEDULERS, 'automation-engine'];

const readRaw = (fn) => {
  const file = path.join(FUNCTIONS_DIR, fn, 'index.js');
  assert.ok(fs.existsSync(file), `Arquivo não encontrado: ${file}`);
  return fs.readFileSync(file, 'utf8');
};

// Remove comentários para que uma cláusula só conte se for código executável.
const loadExecutableSource = (fn) =>
  readRaw(fn)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n');

const extrair = (src, regex, nome, fn) => {
  const m = src.match(regex);
  assert.ok(m, `${nome} não encontrado em ${fn} — atualize o guard se renomeou`);
  return m[0];
};

const RE_VERIFICAR = /const verificarZapiConectada = async \(\) => \{[\s\S]*?\n\};/;

/** Monta verificarZapiConectada real com um httpRequest simulado. */
// 'url' in opts (não default de parâmetro): undefined explícito precisa chegar.
const montarVerificar = (fn, opts = {}) => {
  const { resposta, erro } = opts;
  const url = 'url' in opts ? opts.url : 'https://send-whatsapp.example.run.app';
  const src = extrair(readRaw(fn), RE_VERIFICAR, 'verificarZapiConectada', fn);
  const chamadas = [];
  const httpRequest = async (u, options) => {
    chamadas.push({ url: u, options });
    if (erro) throw erro;
    return resposta;
  };
  // eslint-disable-next-line no-new-func
  const verificar = new Function(
    'httpRequest', 'SEND_WHATSAPP_URL', 'WEBHOOK_SECRET', 'ZAPI_STATUS_TIMEOUT_MS',
    `${src}; return verificarZapiConectada;`,
  )(httpRequest, url, 'segredo-teste', 20000);
  return { verificar, chamadas };
};

const ok200 = (obj) => ({ statusCode: 200, body: JSON.stringify(obj) });

// ─── 1. Gate: comportamento real, fail-closed ───────────────────────────
for (const fn of CONSUMIDORES_GATE) {
  test(`${fn}: gate só libera com connected E smartphoneConnected === true`, async () => {
    const { verificar, chamadas } = montarVerificar(fn, {
      resposta: ok200({ success: true, connected: true, smartphoneConnected: true }),
    });
    const r = await verificar();
    assert.equal(r.conectada, true);

    // Consulta o endpoint de status do send-whatsapp, autenticada, via GET.
    assert.equal(chamadas.length, 1);
    const u = new URL(chamadas[0].url);
    assert.equal(u.searchParams.get('action'), 'status');
    assert.equal(chamadas[0].options.method, 'GET');
    assert.equal(chamadas[0].options.headers['x-webhook-secret'], 'segredo-teste');
  });

  test(`${fn}: gate é FAIL-CLOSED em toda resposta duvidosa`, async () => {
    const casos = [
      ['smartphone desconectado', { resposta: ok200({ connected: true, smartphoneConnected: false }) }],
      ['instância desconectada', { resposta: ok200({ connected: false, smartphoneConnected: true }) }],
      ['assinatura vencida', { resposta: ok200({ connected: false, smartphoneConnected: false, erro: 'You must subscribe to this instance again' }) }],
      ['booleano como string', { resposta: ok200({ connected: 'true', smartphoneConnected: 'true' }) }],
      ['campos ausentes', { resposta: ok200({}) }],
      ['corpo null', { resposta: { statusCode: 200, body: 'null' } }],
      ['corpo ilegível', { resposta: { statusCode: 200, body: '<html>erro</html>' } }],
      ['corpo vazio', { resposta: { statusCode: 200, body: '' } }],
      ['send-whatsapp 502', { resposta: { statusCode: 502, body: '{"connected":true,"smartphoneConnected":true}' } }],
      ['send-whatsapp 401', { resposta: { statusCode: 401, body: '{}' } }],
      ['send-whatsapp 503', { resposta: { statusCode: 503, body: '{}' } }],
      ['timeout', { erro: new Error('Request timeout (20s)') }],
      ['URL ausente', { url: undefined, resposta: ok200({ connected: true, smartphoneConnected: true }) }],
    ];
    for (const [nome, opts] of casos) {
      const { verificar } = montarVerificar(fn, opts);
      const r = await verificar();
      assert.equal(r.conectada, false, `${fn}: "${nome}" deveria bloquear o tick`);
      assert.ok(typeof r.detalhe === 'string' && r.detalhe.length > 0, `${fn}: "${nome}" sem detalhe`);
    }
  });
}

test('gate: as 3 cópias de verificarZapiConectada são idênticas (paridade)', () => {
  const [base, ...resto] = CONSUMIDORES_GATE.map((fn) => extrair(readRaw(fn), RE_VERIFICAR, 'verificarZapiConectada', fn));
  for (const [i, outra] of resto.entries()) {
    assert.equal(outra, base, `verificarZapiConectada divergiu em ${CONSUMIDORES_GATE[i + 1]} — mantenha as cópias iguais`);
  }
});

test('gate: send-whatsapp sinaliza Z-API indisponível com o MESMO código que os consumidores esperam', () => {
  for (const fn of [...CONSUMIDORES_GATE, 'send-whatsapp']) {
    assert.ok(
      loadExecutableSource(fn).includes('const HTTP_ZAPI_INDISPONIVEL = 503;'),
      `${fn}: HTTP_ZAPI_INDISPONIVEL deve ser 503 (contrato send-whatsapp ↔ chamadores)`,
    );
  }
});

// ─── 2. Schedulers: gate ANTES do CAS, aborto sem marcar ────────────────
const handlerDe = (src, entry) => {
  const idx = src.indexOf(`functions.http('${entry}'`);
  assert.ok(idx !== -1, `handler ${entry} não encontrado`);
  return src.slice(idx);
};

const assertOrdem = (src, marcos, contexto) => {
  let anterior = -1;
  for (const marco of marcos) {
    const idx = src.indexOf(marco, anterior + 1);
    assert.ok(idx !== -1, `${contexto}: "${marco}" ausente ou fora de ordem (esperado: ${marcos.join(' → ')})`);
    anterior = idx;
  }
};

test('process-pending-whatsapp: tick aborta ANTES de buscar leads e de qualquer CAS', () => {
  const src = loadExecutableSource('process-pending-whatsapp');
  const handler = handlerDe(src, 'processPendingWhatsApp');
  assertOrdem(handler, [
    'await verificarZapiConectada()',
    'if (!zapi.conectada)',
    "'zapi_desconectada_tick_abortado'",
    'return res.status(',
    'await fetchPendingLeads()',
    'await markWhatsAppSent(',
  ], 'process-pending-whatsapp');

  // O único CAS do arquivo é o do handler, depois do gate.
  const casFora = src.slice(0, src.indexOf("functions.http('processPendingWhatsApp'"));
  assert.ok(!casFora.includes('await markWhatsAppSent('), 'CAS chamado fora do handler (pularia o gate)');
});

test('process-followup-whatsapp: tick aborta ANTES dos dois lotes (e do CAS dentro deles)', () => {
  const src = loadExecutableSource('process-followup-whatsapp');
  const handler = handlerDe(src, 'processFollowupWhatsApp');
  assertOrdem(handler, [
    'await verificarZapiConectada()',
    'if (!zapi.conectada)',
    "'zapi_desconectada_tick_abortado'",
    'return res.status(',
    'await processFollowupBatch(1',
    'processFollowupBatch(2',
  ], 'process-followup-whatsapp');

  // O CAS mora no lote; o lote só é chamado pelo handler, depois do gate.
  const antesDoHandler = src.slice(0, src.indexOf("functions.http('processFollowupWhatsApp'"));
  assert.ok(antesDoHandler.includes('await markFollowupSent('), 'CAS do follow-up sumiu do lote');
  assert.ok(!antesDoHandler.includes('await processFollowupBatch('), 'lote chamado fora do handler (pularia o gate)');
});

const RE_RECUSA = /const zapiRecusouConfirmado = \(statusCode, body\) => \{[\s\S]*?\n\};/;

for (const fn of CONSUMIDORES_GATE) {
  test(`${fn}: só a recusa CONFIRMADA (503 + zapi_indisponivel) conta como "nada entregue"`, () => {
    const src = extrair(readRaw(fn), RE_RECUSA, 'zapiRecusouConfirmado', fn);
    // eslint-disable-next-line no-new-func
    const recusou = new Function('HTTP_ZAPI_INDISPONIVEL', `${src}; return zapiRecusouConfirmado;`)(503);
    assert.equal(recusou(503, '{"success":false,"zapi_indisponivel":true,"results":[]}'), true);
    // 503 do próprio Cloud Run (função caiu, pode ter enviado antes): ambíguo.
    assert.equal(recusou(503, 'Service Unavailable'), false);
    assert.equal(recusou(503, '{}'), false);
    assert.equal(recusou(503, '{"zapi_indisponivel":"true"}'), false);
    assert.equal(recusou(500, '{"zapi_indisponivel":true}'), false);
    assert.equal(recusou(200, '{"zapi_indisponivel":true}'), false);
    assert.equal(recusou(503, ''), false);
  });
}

test('gate: as 3 cópias de zapiRecusouConfirmado são idênticas (paridade)', () => {
  const [base, ...resto] = CONSUMIDORES_GATE.map((fn) => extrair(readRaw(fn), RE_RECUSA, 'zapiRecusouConfirmado', fn));
  for (const outra of resto) assert.equal(outra, base, 'zapiRecusouConfirmado divergiu entre as CFs');
});

// Executa o "desfazer CAS" real com um httpRequest simulado.
const montarDesfazer = (fn, nome, assinatura, resposta) => {
  const re = new RegExp(`const ${nome} = async \\(${assinatura}\\) => \\{[\\s\\S]*?\\n\\};`);
  const src = extrair(readRaw(fn), re, nome, fn);
  const chamadas = [];
  const httpRequest = async (url, options, body) => {
    chamadas.push({ url, options, body });
    return resposta;
  };
  // eslint-disable-next-line no-new-func
  const desfazer = new Function(
    'httpRequest', 'SUPABASE_URL', 'SUPABASE_SERVICE_KEY', 'SUPABASE_SCHEMA',
    `${src}; return ${nome};`,
  )(httpRequest, 'https://db.example.co', 'chave', 'public');
  return { desfazer, chamadas };
};

test('process-pending-whatsapp: desfazer o CAS só toca o lead E o timestamp desta execução', async () => {
  const ts = '2026-12-08T23:15:42.123Z';
  const { desfazer, chamadas } = montarDesfazer(
    'process-pending-whatsapp', 'desfazerMarcacaoWhatsApp', 'submissionId, sentAt',
    { statusCode: 200, body: '[{"id":"abc"}]' },
  );
  assert.equal(await desfazer('abc', ts), true);
  const u = new URL(chamadas[0].url);
  assert.equal(chamadas[0].options.method, 'PATCH');
  assert.equal(u.searchParams.get('id'), 'eq.abc');
  assert.equal(u.searchParams.get('whatsapp_sent_at'), `eq.${ts}`, 'sem o filtro do timestamp apagaria marcação de outra execução');
  assert.deepEqual(JSON.parse(chamadas[0].body), { whatsapp_sent_at: null });

  // Sem id ou sem timestamp: não arrisca.
  const vazio = montarDesfazer('process-pending-whatsapp', 'desfazerMarcacaoWhatsApp', 'submissionId, sentAt', { statusCode: 200, body: '[]' });
  assert.equal(await vazio.desfazer(null, ts), false);
  assert.equal(await vazio.desfazer('abc', undefined), false);
  assert.equal(vazio.chamadas.length, 0);

  // 0 linhas (outra execução já remarcou): não desfez.
  const nada = montarDesfazer('process-pending-whatsapp', 'desfazerMarcacaoWhatsApp', 'submissionId, sentAt', { statusCode: 200, body: '[]' });
  assert.equal(await nada.desfazer('abc', ts), false);
});

test('process-followup-whatsapp: desfazer o CAS só toca o lead, a coluna E o timestamp desta execução', async () => {
  const ts = '2026-12-08T23:15:42.123Z';
  const { desfazer, chamadas } = montarDesfazer(
    'process-followup-whatsapp', 'desfazerMarcacaoFollowup', 'submissionId, column, sentAt',
    { statusCode: 200, body: '[{"id":"abc"}]' },
  );
  assert.equal(await desfazer('abc', 'followup_1_sent_at', ts), true);
  const u = new URL(chamadas[0].url);
  assert.equal(u.searchParams.get('id'), 'eq.abc');
  assert.equal(u.searchParams.get('followup_1_sent_at'), `eq.${ts}`);
  assert.deepEqual(JSON.parse(chamadas[0].body), { followup_1_sent_at: null });
});

test('process-pending-whatsapp: recusa desfaz o CAS e para; exceção/5xx param sem desfazer', () => {
  const src = loadExecutableSource('process-pending-whatsapp');
  // O CAS grava o MESMO timestamp que o desfazer usa como filtro.
  assert.ok(src.includes('await markWhatsAppSent(lead.id, lead.email, lead.athlete_name, whatsappSentAt)'));
  assert.ok(src.includes('whatsapp_sent_at: sentAt,'), 'markWhatsAppSent deve gravar o timestamp recebido');
  assertOrdem(src, [
    'await triggerWhatsApp(lead)',
    'catch (sendErr)',
    'break;',
    RECHECK_PENDING,
    'if (zapiAgora && zapiAgora.conectada)',
    'if (zapiAgora && !zapiAgora.conectada)',
    'await desfazerMarcacaoWhatsApp(lead.id, whatsappSentAt)',
    'break;',
    // Recusa sai ANTES do e-mail de timing do caminho normal: o lead volta à
    // fila e receberia 2x.
    'await triggerEmail(lead)',
    'if (whatsappResult.statusCode >= 500)',
    'break;',
  ], 'process-pending-whatsapp');
});

// Recusa com a instância CONECTADA = problema do número: não desfaz nem para
// (desfazer poria o mesmo lead na frente da fila em todo tick).
const blocoEntre = (src, inicio, fim, contexto) => {
  const a = src.indexOf(inicio);
  const b = src.indexOf(fim, a + 1);
  assert.ok(a !== -1 && b !== -1, `${contexto}: "${inicio}" → "${fim}" não encontrado`);
  return src.slice(a, b);
};
const RECHECK_PENDING = 'const zapiAgora = whatsappResult.zapiRecusou ? await verificarZapiConectada() : null;';
const RECHECK_FOLLOWUP = RECHECK_PENDING;

for (const [fn, desfazer] of [
  ['process-pending-whatsapp', 'desfazerMarcacao'],
  ['process-followup-whatsapp', 'desfazerMarcacao'],
]) {
  test(`${fn}: recusa reconsulta o /status — conectada mantém a marcação e não para por isso`, () => {
    const src = loadExecutableSource(fn);
    assert.equal(src.split(RECHECK_PENDING).length - 1, 1, 'a recusa deve reconsultar o /status uma vez');
    const conectada = blocoEntre(src, 'if (zapiAgora && zapiAgora.conectada) {', 'if (zapiAgora && !zapiAgora.conectada) {', fn);
    assert.ok(conectada.includes("'zapi_recusa_com_instancia_conectada'"), 'recusa com a instância conectada deve ser logada');
    assert.ok(!conectada.includes(desfazer), 'com a instância conectada o CAS NÃO pode ser desfeito');
    assert.ok(!conectada.includes('break;'), 'com a instância conectada segue o caminho normal de falha');
    assert.ok(!src.includes('if (whatsappResult.zapiRecusou) {'), 'a recusa não pode desfazer sem reconsultar o /status');
  });
}

test('process-pending-whatsapp: marcação não desfeita mantém o e-mail de timing (sem 2x quando devolve)', () => {
  const src = loadExecutableSource('process-pending-whatsapp');
  const recusa = blocoEntre(src, 'if (zapiAgora && !zapiAgora.conectada) {', 'break;', 'process-pending-whatsapp');
  assert.equal(recusa.split('await triggerEmail(lead)').length - 1, 1, 'um único e-mail no ramo da recusa');
  assertOrdem(recusa, [
    'if (!devolvido) {',
    'await triggerSyncLeads(',
    'if (isAlternativeTiming)',
    'await triggerEmail(lead)',
    'results.push(',
  ], 'process-pending-whatsapp (recusa)');
});

test('process-followup-whatsapp: recusa desfaz o CAS e para; exceção/5xx param; lote 2 não roda', () => {
  const src = loadExecutableSource('process-followup-whatsapp');
  assert.ok(src.includes('markFollowupSent(lead.id, lead.email, lead.athlete_name, followupNumber, followupSentAt)'));
  assert.ok(src.includes('[column]: sentAt,'), 'markFollowupSent deve gravar o timestamp recebido');
  assertOrdem(src, [
    'await triggerFollowupWhatsApp(lead, followupNumber)',
    'catch (sendErr)',
    'interrompido = true;',
    'break;',
    RECHECK_FOLLOWUP,
    'if (zapiAgora && !zapiAgora.conectada)',
    'await desfazerMarcacaoFollowup(lead.id, followupColumn, followupSentAt)',
    'interrompido = true;',
    'break;',
    'if (whatsappResult.statusCode >= 500)',
    'interrompido = true;',
    'break;',
  ], 'process-followup-whatsapp');
  assert.match(src, /followup1\.interrompido\s*\?/, 'lote 1 interrompido não pode seguir para o lote 2');
});

// ─── 3. send-whatsapp: status sem envio + não-2xx quando nada entregou ──
const sendRaw = readRaw('send-whatsapp');
const sendSrc = loadExecutableSource('send-whatsapp');

const montarInterpretar = () => {
  const re = extrair(sendRaw, /const ZAPI_INDISPONIVEL_RE =[\s\S]*?;\n/, 'ZAPI_INDISPONIVEL_RE', 'send-whatsapp');
  const fnSrc = extrair(sendRaw, /const interpretarRespostaZapi = \(statusCode, body\) => \{[\s\S]*?\n\};/, 'interpretarRespostaZapi', 'send-whatsapp');
  // eslint-disable-next-line no-new-func
  return new Function(`${re}; ${fnSrc}; return interpretarRespostaZapi;`)();
};

test('send-whatsapp: erro de assinatura/conexão vira falha de INSTÂNCIA (qualquer status HTTP)', () => {
  const interpretar = montarInterpretar();
  const assinatura = '{"error":"To continue sending a message, you must subscribe to this instance again"}';

  for (const status of [200, 400, 403]) {
    const r = interpretar(status, assinatura);
    assert.equal(r.success, false, `assinatura vencida com HTTP ${status} não pode contar como entregue`);
    assert.equal(r.zapiIndisponivel, true, `assinatura vencida com HTTP ${status} é queda da instância`);
  }
  assert.equal(interpretar(200, '{"error":"You are not connected."}').zapiIndisponivel, true);
  assert.equal(interpretar(401, '{"error":"Client-Token inválido"}').zapiIndisponivel, true);
});

test('send-whatsapp: 5xx da Z-API é AMBÍGUO (pode ter entregue) — falha comum, nunca "instância fora"', () => {
  const interpretar = montarInterpretar();
  const r = interpretar(500, 'Internal Server Error');
  assert.equal(r.success, false);
  assert.equal(r.zapiIndisponivel, false, '5xx viraria 503 → o chamador desfaria o CAS de quem pode ter recebido');
  assert.equal(interpretar(502, '').zapiIndisponivel, false);
});

test('send-whatsapp: envio aceito segue sucesso; erro do número NÃO é queda da instância', () => {
  const interpretar = montarInterpretar();
  const aceito = interpretar(200, '{"zaapId":"3999984263738042930CD6ECDE9VDWSA","messageId":"D241XXXX732339502B68","id":"D241XXXX732339502B68"}');
  assert.equal(aceito.success, true);
  assert.equal(aceito.response.messageId, 'D241XXXX732339502B68');

  const numero = interpretar(400, '{"error":"Phone number is invalid"}');
  assert.equal(numero.success, false);
  assert.equal(numero.zapiIndisponivel, false, 'número ruim é do destinatário, não da instância');

  const ilegivel = interpretar(200, 'ok');
  assert.equal(ilegivel.success, false, 'resposta ilegível não prova entrega');
});

test('send-whatsapp: os 4 envios (texto, link, lista, imagem) passam pelo interpretador', () => {
  const usos = sendSrc.split('return interpretarRespostaZapi(result.statusCode, result.body);').length - 1;
  assert.equal(usos, 4, 'sendMessage, sendLink, sendOptionList e sendImage devem usar interpretarRespostaZapi');
  assert.ok(
    !sendSrc.includes('return { success: true, response: JSON.parse(result.body) }'),
    'sobrou um envio que confia só no status HTTP',
  );
});

test('send-whatsapp: só recusa EXPLÍCITA conta como "nada saiu" (dá para trocar o formato sem duplicar)', () => {
  const interpretar = montarInterpretar();
  assert.equal(interpretar(400, '{"error":"invalid optionList"}').rejeitado, true, '4xx = Z-API recusou');
  assert.equal(interpretar(200, '{"error":"Option list not supported"}').rejeitado, true, '200 com error = recusou');
  assert.equal(interpretar(500, 'Internal Server Error').rejeitado, false, '5xx pode ter entregado');
  assert.equal(interpretar(200, 'ok').rejeitado, false, 'resposta ilegível pode ter entregado');
  const assinatura = '{"error":"To continue sending a message, you must subscribe to this instance again"}';
  assert.equal(interpretar(400, assinatura).rejeitado, false, 'instância fora não é recusa do formato');
  assert.equal(interpretar(200, '{"messageId":"X","id":"X"}').rejeitado, undefined, 'sucesso não tem rejeitado');
});

const RE_NADA_SAIU = /const nadaSaiu = (results\.length > 0 && results\.every\(r => r\.zapiIndisponivel \|\| r\.naoTentado\));\s*if \((nadaSaiu && results\.some\(r => r\.zapiIndisponivel\))\) \{/;

test('send-whatsapp: 503 (= o chamador desfaz o CAS) SÓ se nenhum destinatário pode ter recebido', () => {
  const m = sendSrc.match(RE_NADA_SAIU);
  assert.ok(m, 'regra do 503 do template ausente ou alterada');
  // eslint-disable-next-line no-new-func
  const responde503 = new Function('results', `const nadaSaiu = ${m[1]}; return ${m[2]};`);

  const recusa = { success: false, zapiIndisponivel: true };
  const pulado = { success: false, naoTentado: true, zapiIndisponivel: true };
  const invalido = { success: false, naoTentado: true };
  const ambiguo = { success: false }; // 5xx/timeout: pode ter entregue
  const entregue = { success: true };

  assert.equal(responde503([recusa]), true);
  assert.equal(responde503([recusa, pulado]), true, 'responsável pulado após a queda não conta como envio');
  assert.equal(responde503([invalido, recusa]), true, 'telefone inválido nunca foi tentado');
  assert.equal(responde503([ambiguo, recusa]), false, 'atleta com 5xx pode ter recebido — desfazer duplicaria');
  assert.equal(responde503([entregue, recusa]), false, 'entrega parcial não é 503');
  assert.equal(responde503([invalido]), false, 'sem recusa da instância não é 503');
  assert.equal(responde503([]), false);
});

test('send-whatsapp: falha antes de tentar (telefone inválido) é marcada naoTentado nos 4 envios', () => {
  const marcados = sendSrc.split("return { success: false, naoTentado: true, error: 'Número inválido' };").length - 1;
  assert.equal(marcados, 4, 'sendMessage, sendLink, sendOptionList e sendImage devem marcar naoTentado no número inválido');
});

test('send-whatsapp: 503 quando a Z-API caiu e nada foi entregue (template e custom)', () => {
  assert.match(sendSrc, RE_NADA_SAIU, 'template: 503 só quando NADA saiu (entrega parcial/ambígua + desfazer duplicaria)');
  assert.ok(
    sendSrc.includes('!result.success && result.zapiIndisponivel'),
    'mensagem custom: Z-API indisponível deve virar não-2xx',
  );
  const usos = sendSrc.split('res.status(HTTP_ZAPI_INDISPONIVEL)').length - 1;
  assert.ok(usos >= 3, `esperado 503 no status sem config, no custom e no template (achou ${usos})`);
});

test('send-whatsapp: queda no envio ao atleta pula o responsável (sem delay) e o 503 vem depois de tudo', () => {
  const handler = handlerDe(sendSrc, 'sendWhatsApp');
  assertOrdem(handler, [
    'const athleteResult = await sendMessage(data.athlete_whatsapp, athleteMsg)',
    'zapiCaiu = athleteResult.zapiIndisponivel === true',
    'if (data.guardian_whatsapp && !zapiCaiu)',
    'await delay(randomDelay)',
    'if (data.guardian_whatsapp && zapiCaiu)',
    "'zapi_indisponivel_responsavel_pulado'",
    '} else if (data.guardian_whatsapp)',
    'const nadaSaiu = results.length > 0',
    'res.status(HTTP_ZAPI_INDISPONIVEL)',
  ], 'send-whatsapp');
  assert.match(
    blocoEntre(handler, 'if (data.guardian_whatsapp && zapiCaiu)', '} else if (data.guardian_whatsapp)', 'send-whatsapp'),
    /naoTentado: true/, 'responsável pulado deve ser marcado naoTentado',
  );
});

test('send-whatsapp: consulta de status responde ANTES de qualquer envio', () => {
  const handler = handlerDe(sendSrc, 'sendWhatsApp');
  const idxStatus = handler.indexOf("req.query.action === 'status'");
  assert.ok(idxStatus !== -1, 'ramo ?action=status ausente no handler');
  assert.ok(handler.indexOf('return responderStatusZapi(req, res)', idxStatus) !== -1, 'ramo de status deve retornar a resposta');
  for (const envio of ['sendMessage(', 'sendLink(', 'sendImage(', 'fetchMensagensCustom(']) {
    const idx = handler.indexOf(envio);
    assert.ok(idx === -1 || idx > idxStatus, `${envio} roda antes do ramo de status`);
  }
});

// Executa o responderStatusZapi real com Z-API simulada.
const montarResponder = (opts = {}) => {
  const { zapiVars = true, resposta, erro } = opts;
  const secret = 'secret' in opts ? opts.secret : 'segredo';
  const fnSrc = extrair(sendRaw, /const responderStatusZapi = async \(req, res\) => \{[\s\S]*?\n\};/, 'responderStatusZapi', 'send-whatsapp');
  const chamadas = [];
  const httpRequest = async (url, options) => {
    chamadas.push({ url, options });
    if (erro) throw erro;
    return resposta;
  };
  // eslint-disable-next-line no-new-func
  const responder = new Function(
    'httpRequest', 'log', 'WEBHOOK_SECRET', 'ZAPI_INSTANCE_ID', 'ZAPI_TOKEN', 'ZAPI_CLIENT_TOKEN',
    'HTTP_ZAPI_INDISPONIVEL', 'ZAPI_STATUS_TIMEOUT_MS',
    `${fnSrc}; return responderStatusZapi;`,
  )(httpRequest, () => {}, secret, zapiVars ? 'inst' : undefined, zapiVars ? 'tok' : undefined, zapiVars ? 'cli' : undefined, 503, 10000);
  const res = {
    code: null,
    body: null,
    status(c) { this.code = c; return this; },
    send(b) { this.body = b; return this; },
  };
  const req = { headers: { 'x-webhook-secret': 'header' in opts ? opts.header : 'segredo' } };
  return { responder: (r) => responder(req, r), res, chamadas };
};

test('send-whatsapp: status é fail-closed e só consulta /status (nunca envia)', async () => {
  // Sem secret configurado: ninguém consulta.
  let m = montarResponder({ secret: undefined, resposta: ok200({ connected: true, smartphoneConnected: true }) });
  await m.responder(m.res);
  assert.equal(m.res.code, 401);
  assert.equal(m.chamadas.length, 0);

  // Header errado ou ausente: 401 (autenticado aqui, não só no handler).
  for (const header of ['outro', undefined]) {
    m = montarResponder({ header, resposta: ok200({ connected: true, smartphoneConnected: true }) });
    await m.responder(m.res);
    assert.equal(m.res.code, 401, `header ${header} deveria ser recusado`);
    assert.equal(m.chamadas.length, 0);
  }

  // Sem credenciais Z-API: 503, sem chamada.
  m = montarResponder({ zapiVars: false });
  await m.responder(m.res);
  assert.equal(m.res.code, 503);
  assert.equal(m.chamadas.length, 0);

  // Conectada.
  m = montarResponder({ resposta: ok200({ connected: true, smartphoneConnected: true, session: true }) });
  await m.responder(m.res);
  assert.equal(m.res.code, 200);
  assert.equal(m.res.body.connected, true);
  assert.equal(m.res.body.smartphoneConnected, true);
  assert.equal(m.chamadas.length, 1);
  assert.match(m.chamadas[0].url, /\/status$/, 'a consulta deve ir só para /status');
  assert.equal(m.chamadas[0].options.method, 'GET');

  // Assinatura vencida / sessão perdida.
  m = montarResponder({ resposta: ok200({ connected: false, smartphoneConnected: false, error: 'You need to restore the session.' }) });
  await m.responder(m.res);
  assert.equal(m.res.body.connected, false);
  assert.equal(m.res.body.erro, 'You need to restore the session.');

  // HTTP de erro da Z-API nunca vira "conectada", mesmo com corpo otimista.
  m = montarResponder({ resposta: { statusCode: 402, body: '{"connected":true,"smartphoneConnected":true}' } });
  await m.responder(m.res);
  assert.equal(m.res.body.connected, false);
  assert.equal(m.res.body.smartphoneConnected, false);

  // Z-API sem resposta.
  m = montarResponder({ erro: new Error('Request timeout (10s)') });
  await m.responder(m.res);
  assert.equal(m.res.code, 502);
  assert.equal(m.res.body.connected, false);
});

// ─── 4. automation-engine: adia sem claim ───────────────────────────────
const engineRaw = readRaw('automation-engine');
const engineSrc = loadExecutableSource('automation-engine');

test('automation-engine: contemAcaoWhatsapp reconhece WhatsApp em passos e no legado', () => {
  const set = extrair(engineRaw, /const ACOES_WHATSAPP = new Set\(\[[^\]]*\]\);/, 'ACOES_WHATSAPP', 'automation-engine');
  const fnSrc = extrair(engineRaw, /const contemAcaoWhatsapp = \(auto\) => \{[\s\S]*?\n\};/, 'contemAcaoWhatsapp', 'automation-engine');
  // eslint-disable-next-line no-new-func
  const contem = new Function(`${set}; ${fnSrc}; return contemAcaoWhatsapp;`)();

  assert.equal(contem({ acoes: [{ tipo: 'enviar_whatsapp' }] }), true);
  assert.equal(contem({ acoes: [{ tipo: 'criar_tarefa' }, { tipo: 'enviar_whatsapp_custom' }] }), true);
  assert.equal(contem({ passos: [{ tipo: 'condicao' }, { tipo: 'acao', acao: { tipo: 'enviar_whatsapp' } }] }), true);
  assert.equal(contem({ acoes: [{ tipo: 'criar_tarefa' }, { tipo: 'enviar_email_custom' }] }), false);
  assert.equal(contem({ passos: [{ tipo: 'acao', acao: { tipo: 'ia_prompt' } }] }), false);
  // Com passos, o legado é ignorado — mesmo critério do processRun.
  assert.equal(contem({ passos: [{ tipo: 'acao', acao: { tipo: 'criar_tarefa' } }], acoes: [{ tipo: 'enviar_whatsapp' }] }), false);
  assert.equal(contem({ passos: {}, acoes: [{ tipo: 'enviar_whatsapp' }] }), true);
  assert.equal(contem(null), false);
  assert.equal(contem(undefined), false);
});

test('automation-engine: com a Z-API fora, runs de WhatsApp nem entram na fila (sem tomar vaga)', () => {
  const handler = handlerDe(engineSrc, 'automationEngine');
  assertOrdem(handler, [
    'automacoes.filter(contemAcaoWhatsapp)',
    'tickState.zapi = await verificarZapiConectada()',
    'zapiForaNesteTick(tickState)',
    '`&automacao_id=not.in.(${idsWhatsapp.join(\',\')})`',
    'automacao_runs?status=eq.pendente${filtroZapi}',
  ], 'automation-engine (fila)');
  const usos = handler.split('${filtroZapi}').length - 1;
  assert.equal(usos, 3, 'pendentes, retries e órfãos devem excluir os runs de WhatsApp quando a Z-API está fora');
});

test('automation-engine: run de WhatsApp é adiado ANTES do claim se a Z-API caiu no meio do tick', () => {
  const handler = handlerDe(engineSrc, 'automationEngine');
  assertOrdem(handler, [
    'if (contemAcaoWhatsapp(autoDoRun) && !(tickState.zapi && tickState.zapi.conectada === true))',
    'counters.deferred_zapi++;',
    'continue;',
    'await claimRun(run)',
  ], 'automation-engine (laço)');
});

test('automation-engine: falha do send-whatsapp marca a Z-API como fora para o resto do tick', () => {
  const bloco = extrair(engineRaw, /const postSendWhatsapp = async \(payload, tickState\) => \{[\s\S]*?\n\};/, 'postSendWhatsapp', 'automation-engine');
  assert.match(bloco, /catch \(e\) \{\s*tickState\.zapi = \{ conectada: false/, 'exceção no POST deve marcar a Z-API como fora');
  assert.match(bloco, /if \(result\.statusCode >= 500\) \{\s*tickState\.zapi = \{ conectada: false/, '5xx no POST deve marcar a Z-API como fora');
  assert.ok(bloco.includes('zapiRecusou: zapiRecusouConfirmado(result.statusCode, result.body)'));
});

test('automation-engine: recusa confirmada = erro definitivo SEM retry (e devolve o lead no template)', () => {
  const inicioTemplate = engineSrc.indexOf("acao.tipo === 'enviar_whatsapp')");
  const inicioCustom = engineSrc.indexOf("acao.tipo === 'enviar_whatsapp_custom'");
  assert.ok(inicioTemplate !== -1 && inicioCustom !== -1);
  const template = engineSrc.slice(inicioTemplate, inicioCustom);
  assertOrdem(template, [
    'if (zapiForaNesteTick(tickState))',
    'semRetry: true',
    'const marcadoEm = await claimLeadColumn(fsId, elig.casColumn)',
    'await postSendWhatsapp(payload, tickState)',
    'if (result.zapiRecusou)',
    'await instanciaCaiuAposRecusa(tickState)',
    "'zapi_recusa_com_instancia_conectada'",
    'return {',
    'semRetry: true',
    'await desfazerClaimLeadColumn(fsId, elig.casColumn, marcadoEm, runId)',
    'semRetry: true',
  ], 'enviar_whatsapp');
  const conectada = blocoEntre(template, 'await instanciaCaiuAposRecusa(tickState)', 'await desfazerClaimLeadColumn(', 'enviar_whatsapp');
  assert.ok(/return \{/.test(conectada), 'instância conectada deve retornar ANTES de desfazer o claim');

  const proximo = engineSrc.indexOf("acao.tipo === '", inicioCustom + 1);
  const custom = engineSrc.slice(inicioCustom, proximo);
  assertOrdem(custom, [
    'if (zapiForaNesteTick(tickState))',
    'semRetry: true',
    'await postSendWhatsapp(payload, tickState)',
    'if (result.zapiRecusou)',
    'await instanciaCaiuAposRecusa(tickState)',
    'semRetry: true',
  ], 'enviar_whatsapp_custom');

  // Os dois fluxos (passos e legado) encerram o run sem retry no semRetry.
  const semRetryTerminal = engineSrc.match(/if \(erroDefinitivo\) \{\s*await finishRun\(run\.id, 'erro', [^\n]*\}, null\);/g) || [];
  assert.equal(semRetryTerminal.length, 2, 'passos e legado devem fechar o run com erro SEM próxima tentativa');
  assert.equal((engineSrc.match(/if \(r\.semRetry\) erroDefinitivo = true;/g) || []).length, 2);
});

test('automation-engine: recusa reconsulta o /status e o gate do tick segue o resultado', async () => {
  const fnSrc = extrair(engineRaw, /const instanciaCaiuAposRecusa = async \(tickState\) => \{[\s\S]*?\n\};/, 'instanciaCaiuAposRecusa', 'automation-engine');
  const montar = (status) => {
    let consultas = 0;
    const verificarZapiConectada = async () => { consultas++; return status; };
    // eslint-disable-next-line no-new-func
    const fn = new Function('verificarZapiConectada', `${fnSrc}; return instanciaCaiuAposRecusa;`)(verificarZapiConectada);
    return { fn, consultas: () => consultas };
  };

  // postSendWhatsapp já marcou fora (503); o /status diz conectada → o tick volta a enviar.
  const viva = montar({ conectada: true, detalhe: 'Z-API conectada' });
  const tick1 = { zapi: { conectada: false, detalhe: 'send-whatsapp HTTP 503' } };
  assert.equal(await viva.fn(tick1), false, 'instância conectada: a recusa é do número');
  assert.equal(tick1.zapi.conectada, true, 'o resto do tick não pode ser adiado por um número ruim');
  assert.equal(viva.consultas(), 1);

  const fora = montar({ conectada: false, detalhe: 'connected=false smartphoneConnected=false' });
  const tick2 = { zapi: { conectada: true } };
  assert.equal(await fora.fn(tick2), true);
  assert.equal(tick2.zapi.conectada, false, 'instância fora: o resto do tick é adiado');
});

test('automation-engine: o claim devolve o timestamp e o desfazer filtra por ele', () => {
  const claim = extrair(engineRaw, /const claimLeadColumn = async \(fsId, column\) => \{[\s\S]*?\n\};/, 'claimLeadColumn', 'automation-engine');
  assert.ok(claim.includes('{ [column]: marcadoEm }') && claim.includes('? marcadoEm : null'));
  const desfazer = extrair(engineRaw, /const desfazerClaimLeadColumn = async \(fsId, column, marcadoEm, runId\) => \{[\s\S]*?\n\};/, 'desfazerClaimLeadColumn', 'automation-engine');
  assert.ok(desfazer.includes('`form_submissions?id=eq.${fsId}&${column}=eq.${encodeURIComponent(marcadoEm)}`'));
  assert.ok(desfazer.includes('{ [column]: null }'));
});

// ─── Sanidade: o guard realmente detecta ausência ───────────────────────
test('guard: detecta handler que faz CAS sem consultar o status', () => {
  const fake = "functions.http('processPendingWhatsApp', async (req, res) => { await fetchPendingLeads(); await markWhatsAppSent(1); });";
  assert.throws(() => assertOrdem(fake, ['await verificarZapiConectada()', 'await markWhatsAppSent('], 'fake'));
});
