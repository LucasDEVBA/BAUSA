'use strict';

// ════════════════════════════════════════════════════════════════════════
// GUARD — opções clicáveis do chatbot de boas-vindas (lista da Z-API)
// ════════════════════════════════════════════════════════════════════════
//
// A pergunta do bot pode sair como lista clicável (/send-option-list). Este
// guard trava as duas pontas fora do motor do bot:
//
//   1. send-whatsapp: a lista é validada (limites do WhatsApp) e, se a Z-API
//      RECUSAR, a mesma mensagem sai como texto numerado — a pessoa sempre
//      recebe a pergunta. 5xx não troca de formato (pode ter entregado).
//   2. zapi-inbox: o toque na lista (listResponseMessage) vira o texto da
//      opção. Sem isso o clique chegaria como 'other' e o bot o ignoraria.
//
// O motor do bot é coberto em tests/chatbot-boas-vindas-invariants.test.js.
// Execução local:  node --test tests/*.test.js
// ════════════════════════════════════════════════════════════════════════

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const RAIZ = path.join(__dirname, '..');
const SEND = fs.readFileSync(path.join(RAIZ, 'functions', 'send-whatsapp', 'index.js'), 'utf8');
const INBOX = fs.readFileSync(path.join(RAIZ, 'functions', 'zapi-inbox', 'index.js'), 'utf8');

const extrair = (fonte, re, nome) => {
  const m = fonte.match(re);
  assert.ok(m, `não achei ${nome} — renomeou? atualize este guard`);
  return m[0];
};

// ─── 1. send-whatsapp ────────────────────────────────────────────────────

const montarValidar = () => {
  const sanitize = extrair(SEND, /const sanitize = \(str\) => \{[\s\S]*?\n\};/, 'sanitize');
  const limites = extrair(SEND, /const LISTA_MAX_BOTAO = [\s\S]*?const LISTA_MAX_OPCOES = \d+;/, 'limites da lista');
  const fn = extrair(SEND, /const validarOptionList = \(raw\) => \{[\s\S]*?\n\};/, 'validarOptionList');
  // eslint-disable-next-line no-new-func
  return new Function(`${sanitize}\n${limites}\n${fn}\nreturn validarOptionList;`)();
};

test('send-whatsapp: lista válida passa; fora dos limites do WhatsApp vira null (sai texto)', () => {
  const validar = montarValidar();
  const ok = validar({
    title: 'Escolha uma opção',
    buttonLabel: 'Ver opções',
    options: [{ id: '1', title: 'Sou pai/mãe' }, { title: 'Sou atleta' }],
  });
  assert.deepEqual(ok, {
    title: 'Escolha uma opção',
    buttonLabel: 'Ver opções',
    options: [{ id: '1', title: 'Sou pai/mãe' }, { id: '2', title: 'Sou atleta' }],
  });
  assert.equal(validar(null), null);
  assert.equal(validar({ title: 'T', buttonLabel: 'B', options: [] }), null, 'lista vazia');
  assert.equal(validar({ title: 'T', buttonLabel: 'Um botão comprido demais', options: [{ title: 'a' }] }), null);
  assert.equal(validar({ title: 'T', buttonLabel: 'B', options: [{ title: 'Uma opção comprida demais para a lista' }] }), null);
  const onze = Array.from({ length: 11 }, (_, i) => ({ title: `Opção ${i + 1}` }));
  assert.equal(validar({ title: 'T', buttonLabel: 'B', options: onze }), null, 'WhatsApp aceita até 10');
});

test('send-whatsapp: Z-API recusou a lista → a MESMA mensagem sai como texto', () => {
  const bloco = SEND.slice(SEND.indexOf('const customOptionList ='), SEND.indexOf("log('INFO', 'custom_message_sent'"));
  assert.match(bloco, /result = await sendOptionList\(payload\.phone, payload\.customMessage, customOptionList\);/);
  assert.match(
    bloco,
    /if \(!result\.success && result\.rejeitado\) \{[\s\S]*?result = await sendMessage\(payload\.phone, payload\.customMessage\);/,
    'recusa explícita → texto numerado',
  );
  assert.match(
    SEND,
    /formato: customOptionList && !fallbackTexto \? 'lista' : 'texto'/,
    'pediram lista: a resposta diz em que formato saiu (recusada ou inválida = texto)',
  );
});

test('send-whatsapp: lista só sem link e sem imagem; callers antigos seguem byte a byte', () => {
  assert.match(SEND, /!customLinkUrl && !customImageUrl && payload\.optionList \? validarOptionList\(payload\.optionList\) : null/);
  assert.match(SEND, /\} else \{\n\s+result = await sendMessage\(payload\.phone, payload\.customMessage\);\n\s+\}/, 'sem lista/link/imagem = /send-text');
});

// ─── 2. zapi-inbox ───────────────────────────────────────────────────────

const montarEscolha = () => {
  const fn = extrair(INBOX, /function textoDaEscolha\(p\) \{[\s\S]*?\n\}/, 'textoDaEscolha');
  // eslint-disable-next-line no-new-func
  return new Function(`${fn}\nreturn textoDaEscolha;`)();
};

test('zapi-inbox: toque na lista vira o texto da opção escolhida', () => {
  const escolha = montarEscolha();
  // Formato do webhook "Resposta de lista" da documentação da Z-API.
  assert.equal(escolha({ listResponseMessage: { message: '', title: 'Sou atleta', selectedRowId: '2' } }), 'Sou atleta');
  assert.equal(escolha({ listResponseMessage: { message: 'Agora não', selectedRowId: '2' } }), 'Agora não', 'sem título, usa a descrição');
  assert.equal(escolha({ buttonsResponseMessage: { buttonId: '1', message: 'Tenho uma dúvida' } }), 'Tenho uma dúvida');
  assert.equal(escolha({}), '');
  assert.equal(escolha({ listResponseMessage: { selectedRowId: '1' } }), '', 'sem texto não inventa resposta');
});

test('zapi-inbox: a escolha é lida antes da mídia e sai como tipo text', () => {
  const fn = extrair(INBOX, /function extrairConteudo\(p\) \{[\s\S]*?\n\}/, 'extrairConteudo');
  const iEscolha = fn.indexOf('textoDaEscolha(p)');
  const iMidia = fn.indexOf('for (const t of TIPOS_MIDIA)');
  assert.ok(iEscolha > 0 && iEscolha < iMidia, 'o clique precisa ser lido antes de cair em mídia/other');
  assert.match(fn, /if \(escolha\) return \{ tipo: 'text', texto: escolha,/);
  assert.match(fn, /log\('WARN', 'zapi_escolha_sem_texto'/, 'toque sem texto não pode sumir sem rastro');
});
