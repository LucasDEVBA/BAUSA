'use strict';

// ════════════════════════════════════════════════════════════════════════
// GUARD DE CONTRATO — Mensagem livre ao send-whatsapp (avisos internos)
// ════════════════════════════════════════════════════════════════════════
//
// Bug achado na revisão do PR #465: o aviso "Tem 1 lead esperando sua
// aprovação" (qualify-lead → avisarAprovacaoPendente) ia ao send-whatsapp
// com messageType 'custom' e SEM phone. O send-whatsapp só manda texto livre
// quando recebe messageType 'meeting_confirmed' + customMessage + phone;
// qualquer outra combinação cai nos templates de outreach. Resultado: com o
// canal WhatsApp de lead_aguardando_aprovacao ligado, o CEO recebia o
// template "initial" (nome do atleta + card da agenda) em vez do aviso.
//
// Invariantes travados aqui:
//   1. avisarAprovacaoPendente (código REAL, extraído e executado com HTTP
//      simulado) manda meeting_confirmed + customMessage + phone = CEO, com
//      record.athlete_name e sem telefone/classificação no record.
//   2. Esse payload passa na condição REAL do caminho de mensagem livre do
//      send-whatsapp (extraída do código; se ela mudar, o teste reavalia).
//   3. Varredura das CFs que chamam SEND_WHATSAPP_URL: messageType literal
//      só pode ser um tipo que o send-whatsapp reconhece; payload com
//      customMessage exige meeting_confirmed + phone; meeting_confirmed
//      exige customMessage + phone.
//
// Nenhuma chamada de rede, nenhum envio.
//
// Execução local:  node --test tests/*.test.js
// ════════════════════════════════════════════════════════════════════════

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const FUNCTIONS_DIR = path.join(__dirname, '..', 'functions');
const SEND_WHATSAPP = 'send-whatsapp';

const readRaw = (fn) => {
  const file = path.join(FUNCTIONS_DIR, fn, 'index.js');
  assert.ok(fs.existsSync(file), `Arquivo não encontrado: ${file}`);
  return fs.readFileSync(file, 'utf8');
};

// Remove comentários para que só código executável conte.
const loadExecutableSource = (fn) =>
  readRaw(fn)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n');

const extrair = (src, regex, nome, fn) => {
  const m = src.match(regex);
  assert.ok(m, `${nome} não encontrado em ${fn} — atualize o guard se renomeou`);
  return m;
};

// ─── Roteamento real do send-whatsapp ───────────────────────────────────
const RE_MESSAGE_TYPE = /const messageType = (payload\.messageType \|\| '[a-z_0-9]+');/;
const RE_ROTA_LIVRE = /if \((messageType === 'meeting_confirmed'[^\n{]*?)\) \{/;

/** Devolve (payload) => true se o send-whatsapp trataria como texto livre. */
const montarRoteador = () => {
  const src = loadExecutableSource(SEND_WHATSAPP);
  const [, exprTipo] = extrair(src, RE_MESSAGE_TYPE, 'derivação do messageType', SEND_WHATSAPP);
  const [, condicao] = extrair(src, RE_ROTA_LIVRE, 'condição do caminho de mensagem livre', SEND_WHATSAPP);
  // eslint-disable-next-line no-new-func
  return new Function('payload', `const messageType = ${exprTipo}; return Boolean(${condicao});`);
};

/** Tipos que o send-whatsapp distingue (comparações literais + o default). */
const tiposReconhecidos = () => {
  const src = loadExecutableSource(SEND_WHATSAPP);
  const tipos = new Set([...src.matchAll(/messageType === '([a-z_0-9]+)'/g)].map((m) => m[1]));
  const [, exprTipo] = extrair(src, RE_MESSAGE_TYPE, 'derivação do messageType', SEND_WHATSAPP);
  tipos.add(exprTipo.match(/'([a-z_0-9]+)'/)[1]);
  return tipos;
};

// ─── Aviso de aprovação pendente (qualify-lead), executado de verdade ───
const RE_AVISO = /const avisarAprovacaoPendente = async \(lead, classificacao, canais\) => \{[\s\S]*?\n\};/;
const CEO = '5571999990000';
const ENGINE = 'https://engine.example.test';
const CANAIS_WHATSAPP = { lead_aguardando_aprovacao: { whatsapp: true } };

const montarAviso = ({ ceo = CEO, url = 'https://send-whatsapp.example.run.app', resposta = { statusCode: 200, body: '{}' } } = {}) => {
  const [src] = extrair(readRaw('qualify-lead'), RE_AVISO, 'avisarAprovacaoPendente', 'qualify-lead');
  const chamadas = [];
  const httpRequest = async (u, options, body) => {
    chamadas.push({ url: u, options, body });
    return resposta;
  };
  const log = () => {};
  // eslint-disable-next-line no-new-func
  const avisar = new Function(
    'httpRequest', 'log', 'SEND_WHATSAPP_URL', 'CEO_WHATSAPP', 'WEBHOOK_SECRET', 'ENGINE_URL',
    `${src}; return avisarAprovacaoPendente;`,
  )(httpRequest, log, url, ceo, 'segredo-teste', ENGINE);
  return { avisar, chamadas };
};

const LEAD = { id: 'lead-1', athlete_name: 'Maria Teste', email: 'familia@example.test' };

test('qualify-lead: aviso de aprovação vai como mensagem livre para o telefone do CEO', async () => {
  const { avisar, chamadas } = montarAviso();
  const ok = await avisar(LEAD, 'QUENTE', CANAIS_WHATSAPP);

  assert.equal(ok, true);
  assert.equal(chamadas.length, 1, 'deveria fazer exatamente 1 POST ao send-whatsapp');
  const { options, body } = chamadas[0];
  assert.equal(options.method, 'POST');
  assert.equal(options.headers['x-webhook-secret'], 'segredo-teste');

  const payload = JSON.parse(body);
  assert.equal(payload.messageType, 'meeting_confirmed');
  assert.equal(payload.phone, CEO);
  assert.match(payload.customMessage, /esperando sua aprovação/);
  assert.match(payload.customMessage, /Maria Teste/);
  assert.ok(payload.customMessage.includes(`${ENGINE}/leads?aprovacoes=1`), 'aviso sem o link da fila');

  // O send-whatsapp valida record.athlete_name antes do roteamento.
  assert.equal(payload.record.athlete_name, 'Maria Teste');
  // Sem telefone no record: se o roteamento mudar, o caminho de templates
  // fica sem destinatário em vez de mandar o outreach ao CEO.
  for (const campo of ['guardian_whatsapp', 'athlete_whatsapp', 'qualification_classification']) {
    assert.equal(payload.record[campo], undefined, `record não pode levar ${campo}`);
  }
});

test('qualify-lead: o payload do aviso cai no caminho de mensagem livre REAL do send-whatsapp', async () => {
  const roteador = montarRoteador();
  const { avisar, chamadas } = montarAviso();
  await avisar(LEAD, 'MORNO', CANAIS_WHATSAPP);
  assert.equal(roteador(JSON.parse(chamadas[0].body)), true, 'o aviso cairia nos templates de outreach');

  // Regressão documentada: o formato antigo ia para o template "initial".
  const formatoAntigo = {
    record: { athlete_name: 'Maria Teste', guardian_whatsapp: CEO },
    messageType: 'custom',
    customMessage: 'aviso',
  };
  assert.equal(roteador(formatoAntigo), false);
});

test('qualify-lead: aviso não dispara com canal desligado, sem CEO ou sem URL', async () => {
  const casos = [
    ['canal WhatsApp desligado', {}, { lead_aguardando_aprovacao: { whatsapp: false } }],
    ['canais ausentes', {}, undefined],
    ['CEO_WHATSAPP ausente', { ceo: '' }, CANAIS_WHATSAPP],
    ['SEND_WHATSAPP_URL ausente', { url: '' }, CANAIS_WHATSAPP],
  ];
  for (const [nome, opts, canais] of casos) {
    const { avisar, chamadas } = montarAviso(opts);
    const ok = await avisar(LEAD, 'QUENTE', canais);
    assert.equal(ok, false, `"${nome}" deveria devolver false`);
    assert.equal(chamadas.length, 0, `"${nome}" não pode chamar o send-whatsapp`);
  }
});

test('qualify-lead: falha HTTP do send-whatsapp devolve false sem lançar', async () => {
  const { avisar } = montarAviso({ resposta: { statusCode: 503, body: '{}' } });
  assert.equal(await avisar(LEAD, 'QUENTE', CANAIS_WHATSAPP), false);
});

// ─── Varredura dos chamadores ───────────────────────────────────────────

/** Índice do `{` que abre o objeto literal que contém a posição `idx`. */
const aberturaDoObjeto = (src, idx) => {
  let profundidade = 0;
  for (let i = idx; i >= 0; i -= 1) {
    if (src[i] === '}') profundidade += 1;
    if (src[i] === '{') {
      if (profundidade === 0) return i;
      profundidade -= 1;
    }
  }
  return -1;
};

const fechamentoDoObjeto = (src, inicio) => {
  let profundidade = 0;
  for (let i = inicio; i < src.length; i += 1) {
    if (src[i] === '{') profundidade += 1;
    if (src[i] === '}') {
      profundidade -= 1;
      if (profundidade === 0) return i;
    }
  }
  return -1;
};

/** Texto do objeto só no 1º nível (objetos aninhados, como o record, somem). */
const primeiroNivel = (objeto) => {
  let profundidade = 0;
  let out = '';
  for (const ch of objeto.slice(1, -1)) {
    if (ch === '{') profundidade += 1;
    if (profundidade === 0) out += ch;
    if (ch === '}') profundidade -= 1;
  }
  return out;
};

const temChave = (texto, chave) => new RegExp(`(^|[\\s,{])${chave}\\s*(:|,|$)`, 'm').test(texto);

/** Payloads (objetos com `record:` ou `messageType:`) das CFs que chamam o send-whatsapp. */
const payloadsDosChamadores = () => {
  const fns = fs.readdirSync(FUNCTIONS_DIR).filter((fn) => {
    if (fn === SEND_WHATSAPP) return false;
    const file = path.join(FUNCTIONS_DIR, fn, 'index.js');
    return fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes('SEND_WHATSAPP_URL');
  });
  const payloads = [];
  for (const fn of fns) {
    const src = loadExecutableSource(fn);
    const inicios = new Set();
    for (const m of src.matchAll(/\b(record|messageType)\s*:/g)) {
      const inicio = aberturaDoObjeto(src, m.index);
      if (inicio >= 0) inicios.add(inicio);
    }
    for (const inicio of inicios) {
      const fim = fechamentoDoObjeto(src, inicio);
      if (fim < 0) continue;
      const topo = primeiroNivel(src.slice(inicio, fim + 1));
      // Só conta como payload do send-whatsapp o objeto com chave messageType.
      if (!temChave(topo, 'messageType')) continue;
      const literal = topo.match(/\bmessageType\s*:\s*'([^']*)'/);
      payloads.push({
        fn,
        linha: src.slice(0, inicio).split('\n').length,
        tipo: literal ? literal[1] : null,
        temCustom: temChave(topo, 'customMessage'),
        temPhone: temChave(topo, 'phone'),
      });
    }
  }
  return payloads;
};

test('chamadores do send-whatsapp: a varredura enxerga os payloads (sanidade do guard)', () => {
  const payloads = payloadsDosChamadores();
  const livres = payloads.filter((p) => p.tipo === 'meeting_confirmed');
  assert.ok(livres.length >= 6, `esperava ≥ 6 payloads de mensagem livre, achou ${livres.length}`);
  assert.ok(
    payloads.some((p) => p.fn === 'qualify-lead' && p.tipo === 'meeting_confirmed'),
    'o aviso do qualify-lead sumiu da varredura',
  );
});

test('chamadores do send-whatsapp: messageType literal é sempre um tipo que o send-whatsapp reconhece', () => {
  const reconhecidos = tiposReconhecidos();
  const desconhecidos = payloadsDosChamadores()
    .filter((p) => p.tipo !== null && !reconhecidos.has(p.tipo))
    .map((p) => `${p.fn} (linha ${p.linha} do código sem comentários): '${p.tipo}'`);
  assert.deepEqual(
    desconhecidos, [],
    `messageType desconhecido cai no template "initial". Reconhecidos: ${[...reconhecidos].join(', ')}`,
  );
});

test('chamadores do send-whatsapp: mensagem livre = meeting_confirmed + customMessage + phone', () => {
  const quebrados = payloadsDosChamadores()
    .filter((p) => p.temCustom || p.tipo === 'meeting_confirmed')
    .filter((p) => p.tipo !== 'meeting_confirmed' || !p.temCustom || !p.temPhone)
    .map((p) => `${p.fn} (linha ${p.linha} do código sem comentários): tipo=${p.tipo} customMessage=${p.temCustom} phone=${p.temPhone}`);
  assert.deepEqual(quebrados, [], 'payload de mensagem livre incompleto cai nos templates de outreach');
});
