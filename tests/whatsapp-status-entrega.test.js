'use strict';

// ════════════════════════════════════════════════════════════════════════
// GUARD — avisos de entrega/leitura do WhatsApp ("recebeu? leu?")
// ════════════════════════════════════════════════════════════════════════
// Pedido do dono em 30/12/2026: ver no Claude se o lead recebeu, leu e
// respondeu. O aviso chega na MESMA função que grava as conversas (zapi-inbox),
// então o que não pode acontecer é ele estragar o que já funciona:
//   1. aviso nunca vira linha no espelho nem é repassado aos Fluxos;
//   2. falha ao gravar o aviso não vira 500 (a Z-API re-tentaria em loop);
//   3. aviso de grupo, SENT e READ_BY_ME não dizem que o LEAD recebeu/leu;
//   4. a escrita é só pela RPC, com service_role.
// A função é EXECUTADA aqui, com a rede falsa.
// ════════════════════════════════════════════════════════════════════════

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const https = require('node:https');
const Module = require('node:module');
const path = require('node:path');

const RAIZ = path.join(__dirname, '..');
const TOKEN = 'token-de-teste';

/** Carrega a CF com framework falso e devolve o handler. */
function carregarHandler() {
  Object.assign(process.env, {
    ZAPI_INBOX_TOKEN: TOKEN,
    SUPABASE_URL: 'https://banco.teste',
    SUPABASE_SERVICE_KEY: 'chave-de-teste',
    FLUXO_ENGINE_URL: 'https://fluxos.teste/x',
    WEBHOOK_SECRET: 's',
  });
  let handler;
  const original = Module._load;
  Module._load = (nome, ...resto) =>
    nome === '@google-cloud/functions-framework' ? { http: (_n, fn) => { handler = fn; } } : original(nome, ...resto);
  try {
    require(path.join(RAIZ, 'functions', 'zapi-inbox', 'index.js'));
  } finally {
    Module._load = original;
  }
  return handler;
}
const handler = carregarHandler();

/** Executa a CF com a rede falsa: devolve a resposta e os pedidos que ela fez. */
async function receber(payload, statusDoBanco = 200) {
  const pedidos = [];
  const real = { request: https.request, log: console.log };
  https.request = (opcoes, aoResponder) => {
    const req = new EventEmitter();
    let corpo = '';
    Object.assign(req, {
      write: (t) => { corpo += t; },
      setTimeout: () => req,
      destroy: () => {},
      end: (t) => {
        corpo += t ?? '';
        pedidos.push({ host: opcoes.hostname, caminho: opcoes.path, headers: opcoes.headers, corpo: corpo ? JSON.parse(corpo) : null });
        const res = new EventEmitter();
        res.statusCode = statusDoBanco;
        res.headers = {};
        setImmediate(() => {
          aoResponder(res);
          res.emit('data', Buffer.from('[]'));
          res.emit('end');
          res.emit('close');
        });
      },
    });
    return req;
  };
  console.log = () => {};
  const resposta = {};
  const res = { status: (c) => { resposta.status = c; return res; }, send: (b) => { resposta.corpo = b; return res; } };
  try {
    await handler({ query: { token: TOKEN }, body: payload, headers: {} }, res);
  } finally {
    https.request = real.request;
    console.log = real.log;
  }
  return { ...resposta, pedidos };
}

// Formato da documentação da Z-API ("Webhook de status da mensagem").
const AVISO = {
  instanceId: 'instance.id', status: 'READ', ids: ['999999999999999999999'], momment: 1632234645000,
  phoneDevice: 0, phone: '5544999999999', type: 'MessageStatusCallback', isGroup: false,
};

test('1: entregue e lida são gravadas só pela RPC, sem tocar no espelho nem nos Fluxos', async () => {
  for (const [status, esperado] of [['RECEIVED', 'entregue'], ['READ', 'lida'], ['PLAYED', 'lida']]) {
    const r = await receber({ ...AVISO, status });
    assert.equal(r.status, 200);
    assert.equal(r.pedidos.length, 1, `${status}: um pedido só, à RPC`);
    const [p] = r.pedidos;
    assert.equal(p.caminho, '/rest/v1/rpc/whatsapp_status_registrar');
    assert.equal(p.headers['Content-Profile'], 'public', 'o Engine lê public em todo ambiente');
    assert.deepEqual(p.corpo, { p_ids: AVISO.ids, p_status: esperado, p_em: '2021-09-21T14:30:45.000Z' });
  }
});

test('2: banco fora do ar não vira erro para a Z-API', async () => {
  const r = await receber(AVISO, 500);
  assert.equal(r.status, 200);
});

test('2b: horário impossível não derruba a função', async () => {
  const r = await receber({ ...AVISO, momment: 9e15 });
  assert.equal(r.status, 200);
  assert.match(r.pedidos[0].corpo.p_em, /^\d{4}-\d{2}-\d{2}T/);
});

test('3: o que não prova que o lead recebeu ou leu é ignorado', async () => {
  for (const troca of [
    { status: 'SENT' }, { status: 'READ_BY_ME' }, { status: 'toString' }, { status: undefined },
    { isGroup: true }, { isGroup: 'true' }, { ids: [] }, { ids: 'abc' }, { ids: [1, null] }, { type: 'PresenceChatCallback' },
  ]) {
    const r = await receber({ ...AVISO, ...troca });
    assert.equal(r.status, 200, JSON.stringify(troca));
    assert.deepEqual(r.pedidos, [], `gravou com ${JSON.stringify(troca)}`);
  }
});

test('4: mensagem comum segue para o espelho como sempre', async () => {
  const r = await receber({
    type: 'ReceivedCallback', messageId: 'ABC', phone: '5544999999999', fromMe: false, momment: 1632234645000, text: { message: 'oi' },
  });
  assert.equal(r.status, 200);
  assert.ok(r.pedidos.some((p) => p.caminho.startsWith('/rest/v1/whatsapp_mensagens?on_conflict=message_id')));
  assert.ok(!r.pedidos.some((p) => p.caminho.includes('whatsapp_status_registrar')));
});

test('5: só a service_role escreve; quem lê é o CEO', () => {
  const pasta = path.join(RAIZ, 'supabase', 'migrations');
  const sql = fs.readdirSync(pasta).filter((f) => f.endsWith('_whatsapp_status_entrega.sql')).map((f) => fs.readFileSync(path.join(pasta, f), 'utf8')).join('\n');
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.whatsapp_status_registrar\([^)]*\) FROM PUBLIC, anon, authenticated;/);
  assert.match(sql, /REVOKE ALL ON public\.whatsapp_status_entrega FROM anon, authenticated;/);
  assert.match(sql, /FOR SELECT TO authenticated\s*\n\s*USING \(public\.get_user_papel\(\) = 'ceo'\);/);
});
