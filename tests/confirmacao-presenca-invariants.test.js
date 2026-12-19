'use strict';

// ════════════════════════════════════════════════════════════════════════
// GUARD DE INVARIANTE — confirmação de presença da Reunião Estratégica
// ════════════════════════════════════════════════════════════════════════
//
// O fluxo escreve para famílias REAIS com reunião marcada e mexe na agenda do
// CEO (libera o horário de quem remarca). Este guard trava:
//
//   1. As DUAS travas (linha do fluxo `ativo` + config `modo`), fail-closed,
//      e o nascimento DESLIGADO na migration.
//   2. O roteiro do quadro (e34–e61) + decisões do CEO de 19/12: véspera,
//      "1" confirma, "2" pergunta se é isso mesmo antes de liberar, 2º pedido
//      3h antes só para quem não respondeu, link 1h antes, avisos ao CEO,
//      Follow-up 1 48h depois de remarcar sem novo agendamento, quem agenda
//      com menos de 24h recebe só o aviso de 1h, envios a qualquer hora.
//   3. A execução vale para UM evento: deal mudou → encerra calada.
//   4. Envio ambíguo nunca repete (a família não recebe a mesma mensagem 2x).
//   5. Integração: motor (antes do chatbot, só em produção), calendar-webhook
//      (liberar com segredo, só o evento do próprio deal), chatbot autônomo
//      e Engine (cópia dos textos, ordem das travas na action).
//
// As conversas rodam de ponta a ponta com um banco em memória.
// Execução local:  node --test tests/
// ════════════════════════════════════════════════════════════════════════

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const RAIZ = path.join(__dirname, '..');
const MODULO = path.join(RAIZ, 'functions', 'fluxo-engine', 'confirmacao-presenca.js');
const ENGINE_FILE = path.join(RAIZ, 'functions', 'fluxo-engine', 'index.js');
const CALENDAR_FILE = path.join(RAIZ, 'functions', 'calendar-webhook', 'index.js');
const AUTONOMO_FILE = path.join(RAIZ, 'functions', 'chatbot-autonomo', 'index.js');
const MIGRATION_FILE = path.join(RAIZ, 'supabase', 'migrations', '20261219180000_confirmacao_presenca.sql');
const MIGRATION_BOT_FILE = path.join(RAIZ, 'supabase', 'migrations', '20261211120000_chatbot_boas_vindas.sql');
const MIGRATION_FLUXOS_FILE = path.join(RAIZ, 'supabase', 'migrations', '20260813014726_fluxos_manychat.sql');
const TEXTOS_MOTOR = path.join(RAIZ, 'functions', 'fluxo-engine', 'confirmacao-presenca-textos.json');
const TEXTOS_ENGINE = path.join(RAIZ, 'apps', 'crm', 'src', 'lib', 'confirmacao-presenca-textos.json');
const ACTION_FILE = path.join(RAIZ, 'apps', 'crm', 'src', 'lib', 'actions', 'confirmacao-presenca.ts');
const QUERIES_FILE = path.join(RAIZ, 'apps', 'crm', 'src', 'lib', 'confirmacao-presenca-queries.ts');
const FLUXOS_QUERIES_FILE = path.join(RAIZ, 'apps', 'crm', 'src', 'lib', 'fluxos-queries.ts');
const SEND_WHATSAPP_FILE = path.join(RAIZ, 'functions', 'send-whatsapp', 'index.js');

const cp = require(MODULO);

const lerFonte = (arquivo) => {
  assert.ok(fs.existsSync(arquivo), `Arquivo não encontrado: ${arquivo}`);
  return fs.readFileSync(arquivo, 'utf8');
};
const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));

const MIN = 60_000;
const HORA = 60 * MIN;
const TEL = '5571988887777';
const OUTRO = '5511977776666';
const CEO = '5571991461565';
const MEET = 'https://meet.google.com/abc-defg-hij';
const LINK_PREMIUM = 'https://bolsaatletausa.com/meet-strategy-joao-silva';
// Segunda-feira 21/12/2026, 10h em Brasília.
const REUNIAO = '2026-12-21T13:00:00.000Z';
const INICIO_RELOGIO = '2026-12-19T12:00:00Z'; // sábado, 9h em Brasília

// ─── Banco em memória + relógio controlado ───────────────────────────────
function cenario({
  ativo = true, modo = 'global', testadores = [], acelerado = false, inicio = INICIO_RELOGIO, ativas = {},
} = {}) {
  let agora = Date.parse(inicio);
  const estado = {
    fluxo: { id: 'fluxo-presenca', ativo },
    cfg: { modo, testadores, teste_acelerado: acelerado },
    deals: new Map(),
    forms: new Map(),
    execs: [],
    contatos: [],
    envios: [],
    followups: [],
    liberacoes: [],
    notificacoes: [],
    eventos: [],
    ativas,
    respostaEnvio: () => ({ enviado: true }),
    respostaFollowup: () => ({ enviado: true }),
    respostaLiberar: () => ({ liberado: true }),
    // Espera do lock ocupado (o teste pode trocá-la para encenar corridas).
    esperar: async () => {},
  };
  const abertas = (e) => ['ativa', 'aguardando_resposta'].includes(e.status);
  const execPorId = (id) => estado.execs.find((e) => e.id === id);

  const repo = {
    lerFluxo: async () => clone(estado.fluxo),
    lerConfig: async () => clone(estado.cfg),
    listarDealsComReuniao: async (desde, ate) =>
      [...estado.deals.values()]
        .filter((d) => d.etapa === 'reuniao_marcada' && !d.deleted_at && d.reuniao_data)
        .filter((d) => Date.parse(d.reuniao_data) >= Date.parse(desde) && Date.parse(d.reuniao_data) <= Date.parse(ate))
        .map(clone),
    lerDeal: async (id) => clone(estado.deals.get(id) ?? null),
    listarExecucoesAbertas: async (fluxoId) => estado.execs.filter((e) => e.fluxo_id === fluxoId && abertas(e)).map(clone),
    obterContato: async (telefone, nome) => {
      let c = estado.contatos.find((x) => x.externo_id === telefone);
      if (!c) {
        c = { id: `contato-${estado.contatos.length + 1}`, externo_id: telefone, nome };
        estado.contatos.push(c);
      }
      return clone(c);
    },
    criarExecucao: async ({ fluxoId, contatoId, dedupeKey, variaveis, retomarEm }) => {
      if (estado.execs.some((e) => e.fluxo_id === fluxoId && e.contato_id === contatoId && e.dedupe_key === dedupeKey)) {
        return null;
      }
      const e = {
        id: `exec-${estado.execs.length + 1}`,
        fluxo_id: fluxoId,
        contato_id: contatoId,
        dedupe_key: dedupeKey,
        status: 'ativa',
        variaveis: clone(variaveis),
        retomar_em: retomarEm,
        lock_until: null,
      };
      estado.execs.push(e);
      return clone(e);
    },
    travarExecucao: async (id, { vencida = false } = {}) => {
      const e = execPorId(id);
      if (!e) return null;
      if (e.lock_until && Date.parse(e.lock_until) >= agora) return null;
      if (vencida && (!abertas(e) || !e.retomar_em || Date.parse(e.retomar_em) > agora)) return null;
      e.lock_until = new Date(agora + cp.LOCK_MS).toISOString();
      return clone(e);
    },
    // CAS como o PostgREST: com lockUntil, só mexe se o lock ainda é aquele.
    liberarExecucao: async (id, lockUntil = null) => {
      const e = execPorId(id);
      if (!lockUntil || e.lock_until === lockUntil) e.lock_until = null;
    },
    salvarExecucao: async (id, patch, lockUntil = null) => {
      const e = execPorId(id);
      if (lockUntil && e.lock_until !== lockUntil) return false;
      Object.assign(e, clone(patch));
      return true;
    },
    marcarDeal: async ({ dealId, evento, eventoId, status, em }) => {
      const d = estado.deals.get(dealId);
      if (!d) return;
      const mesmo = eventoId ? d.google_calendar_event_id === eventoId : d.google_calendar_event_id == null;
      if (!mesmo) return;
      Object.assign(d, { reuniao_confirmacao: status, reuniao_confirmacao_em: em, reuniao_confirmacao_evento: evento });
    },
    linkReuniao: async (meet) => (meet === MEET ? LINK_PREMIUM : null),
    linkAgenda: async (formId) =>
      formId ? `https://bolsaatletausa.com/l/${cp.slugAgenda(formId)}` : 'https://bolsaatletausa.com/agendar',
    lerFormulario: async (id) => clone(estado.forms.get(id) ?? null),
    lerAtivas: async () => clone(estado.ativas),
    notificarEquipe: async (n) => {
      estado.notificacoes.push(n);
    },
  };

  const envio = {
    enviar: async (m) => {
      const resultado = estado.respostaEnvio(m);
      estado.envios.push({ ...m, resultado });
      return resultado;
    },
    enviarFollowup: async (record) => {
      const resultado = estado.respostaFollowup(record);
      estado.followups.push({ record, resultado });
      return resultado;
    },
    liberarHorario: async (args) => {
      estado.liberacoes.push(args);
      return estado.respostaLiberar(args);
    },
  };

  const presenca = cp.criarPresenca({
    repo,
    envio,
    registrarEvento: async (execId, fluxoId, bloco, tipo, detalhe) => {
      estado.eventos.push({ execId, tipo, detalhe });
    },
    agora: () => agora,
    env: { CEO_WHATSAPP: CEO },
    esperar: (ms) => estado.esperar(ms),
  });

  // Mesmo roteiro do rodarTick do motor: vencidas primeiro, depois as reuniões novas.
  const tick = async () => {
    const vencidas = estado.execs.filter(
      (e) => abertas(e) && e.retomar_em && Date.parse(e.retomar_em) <= agora && (!e.lock_until || Date.parse(e.lock_until) < agora)
    );
    for (const e of vencidas) await presenca.processarTick(clone(e));
    await presenca.materializar();
  };

  /** Avança o relógio rodando o tick a cada 5 min, como o Cloud Scheduler. */
  const passarAte = async (quando) => {
    const fim = typeof quando === 'number' ? quando : Date.parse(quando);
    while (agora < fim) {
      agora = Math.min(fim, agora + 5 * MIN);
      await tick();
    }
  };

  let seqMensagem = 0;
  const responder = (texto, telefone = TEL, messageId = `msg-${++seqMensagem}`) =>
    presenca.processarMensagem({ externoId: telefone, texto, messageId });

  const novoDeal = ({
    id = 'deal-1', reuniao = REUNIAO, agendadaEm = '2026-12-17T15:00:00Z', eventoId = 'evt1', telefone = TEL,
    telefoneAtleta = null, idioma = 'pt', etapa = 'reuniao_marcada', link = MEET, formId = `form-${id}`, pais = 'BR',
  } = {}) => {
    const form = {
      id: formId,
      athlete_name: 'João Silva',
      guardian_name: 'Maria Souza',
      guardian_whatsapp: telefone,
      athlete_whatsapp: telefoneAtleta,
      idioma,
      address_country: pais,
    };
    estado.deals.set(id, {
      id,
      etapa,
      deleted_at: null,
      reuniao_data: reuniao,
      reuniao_link: link,
      reuniao_agendada_at: agendadaEm,
      google_calendar_event_id: eventoId,
      reuniao_confirmacao: null,
      reuniao_confirmacao_evento: null,
      atleta: { id: `atleta-${id}`, nome_completo: 'João Silva', form, responsavel: null },
    });
    estado.forms.set(formId, { ...form, qualification_classification: 'QUENTE' });
    return estado.deals.get(id);
  };

  const enviadasPara = (telefone = TEL) => estado.envios.filter((m) => m.telefone === telefone);
  const execDoDeal = (dealId = 'deal-1') => estado.execs.find((e) => e.variaveis?.deal_id === dealId);
  const tiposDeEvento = () => estado.eventos.map((e) => e.detalhe.acao);

  return {
    estado, presenca, tick, passarAte, responder, novoDeal, enviadasPara, execDoDeal, tiposDeEvento,
    agora: () => agora,
    setAgora: (v) => { agora = typeof v === 'number' ? v : Date.parse(v); },
  };
}

const textoPt = (tipo, extra = {}) =>
  cp.montarMensagem(tipo, { idioma: 'pt', inicio: REUNIAO, nome_responsavel: 'Maria Souza', nome_atleta: 'João Silva' }, extra);

// ─── Funções puras ───────────────────────────────────────────────────────
test('gateLiberado: só libera com as DUAS travas ligadas', () => {
  const ligado = { id: 'f', ativo: true };
  const global = cp.normalizarConfig({ modo: 'global' });
  const teste = cp.normalizarConfig({ modo: 'teste', testadores: [TEL] });
  assert.equal(cp.gateLiberado(ligado, global, TEL), true);
  assert.equal(cp.gateLiberado({ id: 'f', ativo: false }, global, TEL), false, 'linha desligada');
  assert.equal(cp.gateLiberado(null, global, TEL), false, 'linha ausente');
  assert.equal(cp.gateLiberado(ligado, cp.normalizarConfig({ modo: 'desligado' }), TEL), false);
  assert.equal(cp.gateLiberado(ligado, teste, TEL), true);
  assert.equal(cp.gateLiberado(ligado, teste, '5571987654321'), false, 'teste: só os números da lista');
  // Testador cadastrado sem o 9º dígito ou sem DDI ainda é o mesmo número.
  assert.equal(cp.gateLiberado(ligado, cp.normalizarConfig({ modo: 'teste', testadores: ['7188887777'] }), TEL), true);
});

test('normalizarConfig: lixo vira desligado (fail-closed)', () => {
  for (const lixo of [null, undefined, '', 'xx', '{', 42, [], { modo: 'ligado' }, { modo: 'GLOBAL' }]) {
    assert.equal(cp.normalizarConfig(lixo).modo, 'desligado', `config ${JSON.stringify(lixo)}`);
  }
  assert.equal(cp.normalizarConfig('{"modo":"teste","testadores":["5571988887777"]}').modo, 'teste');
  assert.equal(cp.normalizarConfig({ modo: 'global' }).teste_acelerado, true);
  assert.equal(cp.normalizarConfig({ modo: 'global', teste_acelerado: false }).teste_acelerado, false);
});

test('interpretarResposta: 1 confirma, 2 remarca; dúvida e pergunta ficam com a equipe', () => {
  const c = (t) => cp.interpretarResposta('confirmacao', t);
  for (const t of ['1', '1.', '1️⃣', 'opção 1', 'Sim', 'sim, confirmo', 'Confirmado!', 'ok', 'Estaremos lá', '1 Confirmo a presença']) {
    assert.equal(c(t), 1, `"${t}" confirma`);
  }
  for (const t of ['2', '2)', '2️⃣', 'Preciso remarcar', 'não vou conseguir', 'Não', 'quero remarcar', '2 Preciso remarcar']) {
    assert.equal(c(t), 2, `"${t}" pede para remarcar`);
  }
  for (const t of ['Qual o link?', '12h', '1 preciso remarcar', 'pode ser às 15h? meu marido chega tarde', '3', 'bom dia']) {
    assert.equal(c(t), null, `"${t}" não é resposta`);
  }
  const k = (t) => cp.interpretarResposta('certeza', t);
  assert.equal(k('1'), 1);
  assert.equal(k('Manter a reunião'), 1);
  assert.equal(k('não quero remarcar'), 1);
  assert.equal(k('2'), 2);
  assert.equal(k('Sim, quero remarcar'), 2);
  assert.equal(k('Sim'), 2, '"quer mesmo remarcar?" → "sim" remarca');
  assert.equal(k('Pode remarcar'), 2);
  assert.equal(k('quero remarcar? não sei'), null);
});

test('ehAmanha usa o calendário de Brasília', () => {
  const reuniao = Date.parse(REUNIAO); // segunda 10h BRT
  assert.equal(cp.ehAmanha(reuniao, Date.parse('2026-12-20T13:00:00Z')), true, 'domingo 10h → amanhã');
  assert.equal(cp.ehAmanha(reuniao, Date.parse('2026-12-21T02:30:00Z')), true, 'domingo 23h30 em Brasília (já segunda em UTC) → amanhã');
  assert.equal(cp.ehAmanha(reuniao, Date.parse('2026-12-20T02:30:00Z')), false, 'sábado 23h30 → é depois de amanhã');
  assert.equal(cp.ehAmanha(reuniao, Date.parse('2026-12-21T11:00:00Z')), false, 'segunda 8h → é hoje');
});

test('planoInicial: antecedência ≥ 24h → véspera; menos → só o aviso de 1h; menos de 10 min → nada', () => {
  const inicio = Date.parse(REUNIAO);
  const deal = (agendadaHorasAntes) => ({ inicio, agendadaEm: inicio - agendadaHorasAntes * HORA });
  const t = inicio - 30 * HORA;
  assert.deepEqual(cp.planoInicial(deal(72), t, false), { proximo: cp.PASSO.CONFIRMACAO, retomarEm: inicio - 24 * HORA });
  assert.equal(cp.planoInicial(deal(20), inicio - 15 * HORA, false).proximo, cp.PASSO.UMA_HORA);
  assert.equal(cp.planoInicial(deal(72), inicio - 2 * HORA, false).proximo, cp.PASSO.UMA_HORA, 'a 2h do início não pede confirmação');
  assert.equal(cp.planoInicial(deal(72), inicio - 5 * MIN, false), null);
  assert.equal(cp.planoInicial(deal(20), inicio - 15 * HORA, true).proximo, cp.PASSO.CONFIRMACAO, 'teste acelerado pede mesmo assim');
});

test('data e hora no costume de cada idioma, sempre no horário de Brasília', () => {
  const inicio = Date.parse(REUNIAO);
  assert.deepEqual(cp.formatarDataHora('pt', inicio), { data: 'segunda-feira, 21 de dezembro de 2026', hora: '10:00' });
  assert.deepEqual(cp.formatarDataHora('en', inicio), { data: 'Monday, December 21, 2026', hora: '10:00 AM' });
  assert.deepEqual(cp.formatarDataHora('es', inicio), { data: 'lunes, 21 de diciembre de 2026', hora: '10:00' });
});

// ─── Migration e textos ──────────────────────────────────────────────────
test('migration: fluxo e config nascem DESLIGADOS, gate por tabela, CHECK do status', () => {
  const sql = lerFonte(MIGRATION_FILE);
  assert.match(sql, /'confirmacao_presenca',\s*'\{\}'::jsonb,\s*FALSE,/, 'a linha do fluxo nasce com ativo = FALSE');
  assert.match(sql, /'\{"modo":"desligado","testadores":\[\]\}'::jsonb/, 'a config nasce desligada');
  assert.match(sql, /ON CONFLICT \(chave\) DO NOTHING/, 'nunca sobrescreve a config já gravada');
  for (const tabela of ['fluxos', 'configuracoes_sistema', 'deals']) {
    assert.match(sql, new RegExp(`table_schema = 'public' AND table_name = '${tabela}'`), `gate por tabela: ${tabela}`);
  }
  assert.match(sql, /reuniao_confirmacao IN \('pendente', 'confirmada', 'remarcada', 'sem_resposta'\)/);
  // O CHECK novo de gatilho não pode perder nenhum gatilho que já existia.
  const lista = (texto) => {
    const bloco = texto.slice(texto.lastIndexOf('fluxos_gatilho_check CHECK'));
    return new Set([...bloco.slice(0, bloco.indexOf('))')).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]));
  };
  const antes = lista(lerFonte(MIGRATION_BOT_FILE));
  const depois = lista(sql);
  for (const g of antes) assert.ok(depois.has(g), `gatilho ${g} sumiu do CHECK`);
  assert.ok(depois.has('confirmacao_presenca'));
});

test('textos: 3 idiomas completos, palavra por palavra do quadro (sem "Oi!", sem travessão)', () => {
  const tipos = ['confirmacao', 'confirmada', 'certeza', 'remarcar', 'segundo_pedido', 'uma_hora'];
  for (const idioma of ['pt', 'en', 'es']) {
    const t = cp.TEXTOS[idioma];
    for (const tipo of tipos) {
      assert.ok(t[tipo], `${idioma}.${tipo}`);
      assert.doesNotMatch(t[tipo], /—/, `${idioma}.${tipo} sem travessão`);
      assert.doesNotMatch(t[tipo], /^Oi\b/, `${idioma}.${tipo} sem "Oi"`);
    }
    for (const tipo of ['confirmacao', 'segundo_pedido']) assert.match(t[tipo], /\n1 .+\n2 .+$/, `${idioma}.${tipo} termina nas opções`);
    assert.match(t.remarcar, /\{link_agenda\}/);
    assert.match(t.uma_hora, /\{link_reuniao\}/);
    assert.ok(t.card_agenda.titulo && t.card_agenda.descricao);
  }
  assert.match(cp.TEXTOS.pt.confirmacao, /Bolsa Atleta USA/);
  for (const idioma of ['en', 'es']) {
    assert.doesNotMatch(JSON.stringify(cp.TEXTOS[idioma]), /Bolsa Atleta USA/, `${idioma} assina BAU Global`);
  }
  for (const tipo of Object.keys(cp.TEXTOS.ceo)) assert.doesNotMatch(cp.TEXTOS.ceo[tipo], /—/);
});

test('eventos: todo tipo gravado cabe no CHECK de fluxo_eventos (senão a trilha some calada)', async () => {
  const sql = lerFonte(MIGRATION_FLUXOS_FILE);
  const bloco = sql.slice(sql.indexOf('CREATE TABLE IF NOT EXISTS public.fluxo_eventos'));
  const check = bloco.slice(bloco.indexOf('CHECK (tipo IN ('), bloco.indexOf(')),'));
  const aceitos = new Set([...check.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]));
  assert.ok(aceitos.has('mensagem_enviada') && aceitos.has('concluiu'), 'leitura do CHECK');
  for (const [acao, tipo] of Object.entries(cp.TIPO_DO_EVENTO)) assert.ok(aceitos.has(tipo), `${acao} → ${tipo}`);
  // E na prática: uma conversa com remarcação, envio falho e resposta não entendida.
  const s = cenario();
  s.novoDeal();
  let chamadas = 0;
  s.estado.respostaEnvio = () => (chamadas++ === 0 ? { enviado: false, motivo: 'http_503' } : { enviado: true });
  await s.passarAte('2026-12-20T13:15:00Z');
  await s.responder('qual o link?');
  await s.responder('2');
  await s.responder('2');
  await s.passarAte('2026-12-22T15:00:00Z');
  const tipos = new Set(s.estado.eventos.map((e) => e.tipo));
  for (const tipo of tipos) assert.ok(aceitos.has(tipo), `tipo ${tipo} fora do CHECK`);
  assert.ok(s.estado.eventos.every((e) => e.detalhe.acao), 'a ação original fica no detalhe');
});

test('Engine: cópia dos textos idêntica à do motor', () => {
  assert.deepEqual(JSON.parse(lerFonte(TEXTOS_ENGINE)), JSON.parse(lerFonte(TEXTOS_MOTOR)));
});

// ─── Travas ──────────────────────────────────────────────────────────────
test('desligado: nenhuma conversa nasce e nada é enviado', async () => {
  for (const opcoes of [{ ativo: false }, { modo: 'desligado' }]) {
    const s = cenario(opcoes);
    s.novoDeal();
    await s.passarAte('2026-12-21T14:00:00Z');
    assert.equal(s.estado.execs.length, 0, JSON.stringify(opcoes));
    assert.equal(s.estado.envios.length, 0, JSON.stringify(opcoes));
  }
});

test('modo teste: só a reunião do número da lista entra', async () => {
  const s = cenario({ modo: 'teste', testadores: [TEL] });
  s.novoDeal({ id: 'deal-1', telefone: TEL });
  s.novoDeal({ id: 'deal-2', telefone: OUTRO, eventoId: 'evt2' });
  await s.passarAte('2026-12-20T13:05:00Z');
  assert.equal(s.estado.execs.length, 1);
  assert.equal(s.execDoDeal('deal-1').variaveis.telefone, TEL);
  assert.equal(s.enviadasPara(OUTRO).length, 0);
  assert.equal(s.enviadasPara(TEL).length, 1);
});

test('desligar no meio: a resposta não é tratada e nenhum lembrete sai', async () => {
  const s = cenario();
  s.novoDeal();
  await s.passarAte('2026-12-20T13:05:00Z');
  assert.equal(s.enviadasPara().length, 1);
  s.estado.cfg.modo = 'desligado';
  assert.deepEqual(await s.responder('1'), { tratou: false });
  await s.passarAte('2026-12-21T12:30:00Z');
  assert.equal(s.estado.envios.length, 1, 'nem 2º pedido, nem link, nem aviso ao CEO');
  s.estado.fluxo.ativo = false;
  s.estado.cfg.modo = 'global';
  await s.passarAte('2026-12-21T12:45:00Z');
  assert.equal(s.estado.envios.length, 1, 'a linha desligada também trava sozinha');
});

// ─── Conversas inteiras ──────────────────────────────────────────────────
test('caminho feliz: véspera → "1" → confirmada → link 1h antes → fim', async () => {
  const s = cenario();
  s.novoDeal();
  await s.passarAte('2026-12-20T12:55:00Z');
  assert.equal(s.enviadasPara().length, 0, 'nada antes das 24h');
  assert.equal(s.estado.execs.length, 1, 'a conversa nasce na janela de 26h');

  await s.passarAte('2026-12-20T13:05:00Z');
  const [confirmacao] = s.enviadasPara();
  assert.equal(confirmacao.texto, textoPt('confirmacao'));
  assert.match(confirmacao.texto, /Amanhã é a Reunião Estratégica Individual de \*João Silva\*/);
  assert.match(confirmacao.texto, /segunda-feira, 21 de dezembro de 2026, às 10:00h \(Brasília\)/);
  assert.equal(s.estado.deals.get('deal-1').reuniao_confirmacao, 'pendente');

  assert.deepEqual(await s.responder('1'), { tratou: true, acao: 'confirmada' });
  assert.equal(s.enviadasPara()[1].texto, textoPt('confirmada'));
  assert.equal(s.estado.deals.get('deal-1').reuniao_confirmacao, 'confirmada');
  assert.equal(s.estado.deals.get('deal-1').reuniao_confirmacao_evento, `evt1@${REUNIAO}`, 'evento + horário');

  await s.passarAte('2026-12-21T11:55:00Z');
  assert.equal(s.enviadasPara().length, 2, 'confirmou: o 2º pedido não sai');

  await s.passarAte('2026-12-21T12:05:00Z');
  const umaHora = s.enviadasPara()[2];
  assert.equal(umaHora.texto, textoPt('uma_hora', { link_reuniao: LINK_PREMIUM }));
  assert.equal(s.enviadasPara(CEO).length, 0, 'confirmou: o CEO não é avisado');
  assert.equal(s.estado.notificacoes.length, 0);

  await s.passarAte('2026-12-21T13:05:00Z');
  const exec = s.execDoDeal();
  assert.equal(exec.status, 'concluida');
  assert.equal(exec.variaveis.motivo_fim, 'reuniao');
  assert.equal(s.estado.envios.length, 3);
});

test('sem resposta: 2º pedido 3h antes, link 1h antes e "Reunião sem confirmação" ao CEO', async () => {
  const s = cenario();
  s.novoDeal();
  await s.passarAte('2026-12-21T09:55:00Z');
  assert.equal(s.enviadasPara().length, 1);
  await s.passarAte('2026-12-21T10:05:00Z');
  assert.equal(s.enviadasPara()[1].texto, textoPt('segundo_pedido'));

  await s.passarAte('2026-12-21T12:05:00Z');
  const [aviso] = s.enviadasPara(CEO);
  assert.match(aviso.texto, /Reunião sem confirmação/);
  assert.match(aviso.texto, /João Silva/);
  assert.equal(s.estado.notificacoes.length, 1);
  assert.equal(s.estado.notificacoes[0].link, '/pipeline?deal=deal-1');
  assert.equal(s.enviadasPara()[2].texto, textoPt('uma_hora', { link_reuniao: LINK_PREMIUM }));
  assert.equal(s.estado.deals.get('deal-1').reuniao_confirmacao, 'sem_resposta');

  await s.passarAte('2026-12-21T13:05:00Z');
  assert.equal(s.enviadasPara(CEO).length, 1, 'um aviso só');
  assert.equal(s.enviadasPara().length, 3);
});

test('respondeu "1" ao 2º pedido: confirmada e o link ainda sai 1h antes', async () => {
  const s = cenario();
  s.novoDeal();
  await s.passarAte('2026-12-21T10:05:00Z');
  assert.deepEqual(await s.responder('Confirmo'), { tratou: true, acao: 'confirmada' });
  await s.passarAte('2026-12-21T12:05:00Z');
  assert.equal(s.enviadasPara().length, 4);
  assert.equal(s.enviadasPara(CEO).length, 0);
});

test('"2" → pergunta de certeza → "1" mantém a reunião (nada é liberado)', async () => {
  const s = cenario();
  s.novoDeal();
  await s.passarAte('2026-12-20T13:05:00Z');
  assert.deepEqual(await s.responder('2'), { tratou: true, acao: 'certeza' });
  assert.equal(s.enviadasPara()[1].texto, textoPt('certeza'));
  assert.equal(s.estado.liberacoes.length, 0, 'o horário só é liberado depois da certeza');
  assert.deepEqual(await s.responder('1'), { tratou: true, acao: 'confirmada' });
  assert.equal(s.estado.liberacoes.length, 0);
  assert.equal(s.estado.deals.get('deal-1').reuniao_confirmacao, 'confirmada');
  await s.passarAte('2026-12-21T12:05:00Z');
  assert.equal(s.enviadasPara().length, 4, 'confirmacao, certeza, confirmada, link');
  assert.equal(s.enviadasPara(CEO).length, 0);
});

test('"2" → certeza → "2": card da agenda, horário liberado, CEO avisado e Follow-up 1 em 48h', async () => {
  const s = cenario();
  s.novoDeal();
  await s.passarAte('2026-12-20T13:05:00Z');
  await s.responder('Preciso remarcar');
  const t0 = s.agora();
  assert.deepEqual(await s.responder('2'), { tratou: true, acao: 'remarcada' });

  const remarcar = s.enviadasPara()[2];
  const linkAgenda = `https://bolsaatletausa.com/l/${cp.slugAgenda('form-deal-1')}`;
  assert.equal(remarcar.texto, textoPt('remarcar', { link_agenda: linkAgenda }));
  assert.equal(remarcar.card.url, linkAgenda);
  assert.equal(remarcar.card.titulo, cp.TEXTOS.pt.card_agenda.titulo);
  assert.deepEqual(s.estado.liberacoes, [{ dealId: 'deal-1', eventoId: 'evt1' }]);
  const [aviso] = s.enviadasPara(CEO);
  assert.match(aviso.texto, /Reunião remarcada/);
  assert.match(aviso.texto, /segunda-feira, 21 de dezembro de 2026, 10:00h/);
  assert.doesNotMatch(aviso.texto, /Libere manualmente/);
  assert.equal(s.estado.deals.get('deal-1').reuniao_confirmacao, 'remarcada');

  await s.passarAte('2026-12-21T13:30:00Z');
  assert.equal(s.enviadasPara().length, 3, 'remarcou: nem 2º pedido nem link da reunião antiga');
  assert.equal(s.enviadasPara(CEO).length, 1, 'nem "sem confirmação"');
  assert.equal(s.estado.execs.length, 1, 'a reunião antiga não ganha outra conversa');

  await s.passarAte(t0 + 48 * HORA - 5 * MIN);
  assert.equal(s.estado.followups.length, 0);
  await s.passarAte(t0 + 48 * HORA + 5 * MIN);
  assert.equal(s.estado.followups.length, 1);
  assert.equal(s.estado.followups[0].record.id, 'form-deal-1');
  assert.equal(s.execDoDeal().variaveis.motivo_fim, 'followup_enviado');
});

test('remarcou e agendou de novo (mesmo para dentro das 48h): sem Follow-up 1, a reunião nova ganha a sua conversa', async () => {
  const s = cenario();
  const deal = s.novoDeal();
  await s.passarAte('2026-12-20T13:05:00Z');
  await s.responder('2');
  await s.responder('2');
  // calendar-webhook (resync): o deal aponta para o evento novo e o status é consumido.
  Object.assign(deal, {
    google_calendar_event_id: 'evt2',
    reuniao_data: '2026-12-22T13:00:00.000Z',
    reuniao_agendada_at: '2026-12-20T15:00:00Z',
    reuniao_confirmacao: null,
    reuniao_confirmacao_evento: null,
  });
  await s.passarAte('2026-12-22T14:30:00Z');
  const antiga = s.estado.execs.find((e) => e.variaveis.evento_id === 'evt1');
  const nova = s.estado.execs.find((e) => e.variaveis.evento_id === 'evt2');
  assert.equal(antiga.variaveis.motivo_fim, 'reagendou');
  assert.equal(s.estado.followups.length, 0, 'quem agendou de novo nunca recebe "você não agendou"');
  assert.ok(nova, 'a reunião nova tem a própria conversa');
  assert.equal(s.enviadasPara().filter((m) => /Amanhã é/.test(m.texto)).length, 2, 'véspera da antiga e da nova');
});

test('não conseguiu liberar o horário: o CEO recebe o pedido para liberar à mão', async () => {
  const s = cenario();
  s.novoDeal();
  s.estado.respostaLiberar = () => ({ liberado: false, motivo: 'http_500' });
  await s.passarAte('2026-12-20T13:05:00Z');
  await s.responder('2');
  await s.responder('Sim, quero remarcar');
  const [aviso] = s.enviadasPara(CEO);
  assert.match(aviso.texto, /Reunião remarcada/);
  assert.match(aviso.texto, /Libere manualmente/);
});

test('Follow-up 1: Z-API fora (503) tenta de novo; outro erro não repete', async () => {
  for (const [resposta, esperado] of [
    [{ enviado: false, repetir: true, motivo: 'zapi_indisponivel' }, 2],
    [{ enviado: false, repetir: false, motivo: 'http_500' }, 1],
  ]) {
    const s = cenario();
    s.novoDeal();
    let chamadas = 0;
    s.estado.respostaFollowup = () => (chamadas++ === 0 ? resposta : { enviado: true });
    await s.passarAte('2026-12-20T13:05:00Z');
    await s.responder('2');
    await s.responder('2');
    await s.passarAte('2026-12-22T15:00:00Z');
    assert.equal(s.estado.followups.length, esperado, resposta.motivo);
  }
});

test('Follow-up 1 respeita o toggle das automações e, em teste, os dois números do formulário', async () => {
  const desligado = cenario({ ativas: { followup_1: false } });
  desligado.novoDeal();
  await desligado.passarAte('2026-12-20T13:05:00Z');
  await desligado.responder('2');
  await desligado.responder('2');
  await desligado.passarAte('2026-12-22T15:00:00Z');
  assert.equal(desligado.estado.followups.length, 0);
  assert.equal(desligado.execDoDeal().variaveis.motivo_fim, 'followup_desligado');

  const teste = cenario({ modo: 'teste', testadores: [TEL], acelerado: true });
  teste.novoDeal({ telefoneAtleta: OUTRO });
  await teste.passarAte('2026-12-20T13:05:00Z');
  await teste.responder('2');
  await teste.responder('2');
  await teste.passarAte('2026-12-20T14:00:00Z');
  assert.equal(teste.estado.followups.length, 0, 'o template escreve também para o atleta, que não é de teste');
  assert.equal(teste.execDoDeal().variaveis.motivo_fim, 'followup_pulado_teste');
});

test('agendou com menos de 24h: só o link 1h antes, sem pedir confirmação nem avisar o CEO', async () => {
  const s = cenario({ inicio: '2026-12-21T03:00:00Z' });
  s.novoDeal({ agendadaEm: '2026-12-21T03:00:00Z' });
  await s.passarAte('2026-12-21T13:05:00Z');
  assert.equal(s.enviadasPara().length, 1);
  assert.match(s.enviadasPara()[0].texto, /Em 1 hora começa/);
  assert.equal(s.enviadasPara(CEO).length, 0);
});

test('sem link da reunião: o aviso de 1h não sai (nunca o link da agenda do CEO)', async () => {
  const s = cenario();
  s.novoDeal({ link: 'https://calendar.google.com/calendar/event?eid=xyz' });
  await s.passarAte('2026-12-20T13:05:00Z');
  await s.responder('1');
  await s.passarAte('2026-12-21T12:05:00Z');
  assert.equal(s.enviadasPara().length, 2);
  assert.ok(s.tiposDeEvento().includes('passo_pulado'));
});

test('teste acelerado: a reunião de amanhã recebe a confirmação na hora', async () => {
  const s = cenario({ modo: 'teste', testadores: [TEL], acelerado: true, inicio: '2026-12-20T20:00:00Z' });
  s.novoDeal({ agendadaEm: '2026-12-20T19:00:00Z' });
  await s.passarAte('2026-12-20T20:10:00Z');
  assert.equal(s.enviadasPara().length, 1);
  assert.match(s.enviadasPara()[0].texto, /Amanhã é a Reunião/);
});

test('inglês: texto, data e assinatura da BAU Global', async () => {
  const s = cenario();
  s.novoDeal({ idioma: 'en' });
  await s.passarAte('2026-12-20T13:05:00Z');
  const [msg] = s.enviadasPara();
  assert.match(msg.texto, /This is \*BAU Global\*/);
  assert.match(msg.texto, /Monday, December 21, 2026, at 10:00 AM \(Brasília time, GMT-3\)/);
  await s.responder('1');
  assert.match(s.enviadasPara()[1].texto, /Attendance confirmed/);
});

// ─── A conversa vale para UM evento ──────────────────────────────────────
test('reunião mudou pelo Engine/Calendar: a conversa antiga encerra calada e a nova assume', async () => {
  const s = cenario();
  const deal = s.novoDeal();
  await s.passarAte('2026-12-20T13:05:00Z');
  Object.assign(deal, { google_calendar_event_id: 'evt9', reuniao_data: '2026-12-21T18:00:00.000Z' });
  await s.passarAte('2026-12-20T18:05:00Z');
  assert.ok(s.estado.execs.find((e) => e.variaveis.evento_id === 'evt9'), 'a reunião nova ganha a sua conversa');
  assert.equal(s.enviadasPara().length, 2, 'véspera da reunião nova');
  assert.match(s.enviadasPara()[1].texto, /às 15:00h \(Brasília\)/);
  // A antiga ainda está aberta (fecha no próximo passo): a resposta vai para a nova.
  assert.deepEqual(await s.responder('1'), { tratou: true, acao: 'confirmada' });
  assert.equal(s.estado.execs.find((e) => e.variaveis.evento_id === 'evt9').variaveis.etapa, 'confirmada');
  await s.passarAte('2026-12-21T19:05:00Z');
  const antiga = s.estado.execs.find((e) => e.variaveis.evento_id === 'evt1');
  assert.equal(antiga.status, 'concluida');
  assert.equal(antiga.variaveis.motivo_fim, 'reuniao_mudou');
  assert.equal(s.enviadasPara().length, 4, 'confirmação antiga, confirmação nova, confirmada, link — nada da antiga');
  assert.equal(s.enviadasPara(CEO).length, 0);
});

test('deal saiu de "Reunião marcada": encerra calada', async () => {
  const s = cenario();
  const deal = s.novoDeal();
  await s.passarAte('2026-12-20T13:05:00Z');
  deal.etapa = 'perdido';
  await s.passarAte('2026-12-21T13:05:00Z');
  assert.equal(s.execDoDeal().variaveis.motivo_fim, 'etapa_mudou');
  assert.equal(s.estado.envios.length, 1);
});

test('duas linhas de deal para a mesma reunião da mesma família = uma conversa só', async () => {
  const s = cenario();
  s.novoDeal({ id: 'deal-1' });
  s.novoDeal({ id: 'deal-2', eventoId: 'evt1-copia' });
  await s.passarAte('2026-12-20T13:05:00Z');
  assert.equal(s.estado.execs.length, 1);
  assert.equal(s.enviadasPara().length, 1);
});

// ─── Respostas ───────────────────────────────────────────────────────────
test('pergunta ou texto que não é 1/2 fica com a equipe (o fluxo não responde)', async () => {
  const s = cenario();
  s.novoDeal();
  await s.passarAte('2026-12-20T13:05:00Z');
  assert.deepEqual(await s.responder('Qual o link da reunião?'), { tratou: false });
  assert.equal(s.enviadasPara().length, 1);
  assert.ok(s.tiposDeEvento().includes('resposta_nao_entendida'));
});

test('"1" de quem não tem confirmação aberta, ou depois da reunião, não é do fluxo', async () => {
  const s = cenario();
  s.novoDeal();
  await s.passarAte('2026-12-20T13:05:00Z');
  assert.deepEqual(await s.responder('1', OUTRO), { tratou: false });
  s.setAgora('2026-12-21T13:30:00Z');
  assert.deepEqual(await s.responder('1'), { tratou: false });
});

test('já confirmou e manda "1" de novo: silêncio; manda "2": pergunta de certeza', async () => {
  const s = cenario();
  s.novoDeal();
  await s.passarAte('2026-12-20T13:05:00Z');
  await s.responder('1');
  assert.deepEqual(await s.responder('ok'), { tratou: true, acao: 'ja_confirmada' });
  assert.equal(s.enviadasPara().length, 2);
  assert.deepEqual(await s.responder('2'), { tratou: true, acao: 'certeza' });
});

test('telefone sem o 9º dígito (como a Z-API às vezes entrega) ainda casa a resposta', async () => {
  const s = cenario();
  s.novoDeal();
  await s.passarAte('2026-12-20T13:05:00Z');
  assert.deepEqual(await s.responder('1', '557188887777'), { tratou: true, acao: 'confirmada' });
});

// ─── Envio ambíguo ───────────────────────────────────────────────────────
test('envio ambíguo (timeout/5xx) conta como enviado: a família nunca recebe a mesma mensagem duas vezes', async () => {
  const s = cenario();
  s.novoDeal();
  s.estado.respostaEnvio = () => ({ enviado: false, incerto: true, motivo: 'http_502' });
  await s.passarAte('2026-12-20T14:00:00Z');
  assert.equal(s.enviadasPara().length, 1);
  assert.equal(s.execDoDeal().variaveis.etapa, 'aguardando');
  assert.ok(s.tiposDeEvento().includes('envio_incerto'));
});

test('Z-API fora (nada saiu): a confirmação tenta de novo 5 min depois', async () => {
  const s = cenario();
  s.novoDeal();
  let chamadas = 0;
  s.estado.respostaEnvio = () => (chamadas++ === 0 ? { enviado: false, motivo: 'http_503' } : { enviado: true });
  await s.passarAte('2026-12-20T13:15:00Z');
  const tentativas = s.enviadasPara();
  assert.equal(tentativas.length, 2);
  assert.equal(tentativas.filter((m) => m.resultado.enviado).length, 1);
  assert.equal(s.execDoDeal().variaveis.etapa, 'aguardando');
});

// ─── Integração ──────────────────────────────────────────────────────────
test('motor: a confirmação lê a resposta ANTES do chatbot, e só em produção', () => {
  const fonte = lerFonte(ENGINE_FILE);
  const entrada = fonte.slice(fonte.indexOf('const processarEvento'), fonte.indexOf('// GATE DO CEO'));
  const idxPresenca = entrada.indexOf('tentarPresenca(evento)');
  const idxBot = entrada.indexOf('tentarChatbot(evento)');
  assert.ok(idxPresenca > 0 && idxPresenca < idxBot, 'resposta 1/2 vai para a confirmação antes do bot de boas-vindas');
  const tentar = fonte.slice(fonte.indexOf('const tentarPresenca'), fonte.indexOf('// ─── ENTRADA'));
  assert.match(tentar, /if \(!BOT_NESTE_AMBIENTE\) return \{ tratou: false \};/);
  assert.match(tentar, /evento\.ehGrupo === true/, 'grupo nunca responde a confirmação');
  const tick = fonte.slice(fonte.indexOf('const rodarTick'), fonte.indexOf("functions.http('fluxoEngine'"));
  const idxRota = tick.indexOf('confirmacaoPresenca.ehExecucaoDaPresenca(execucao)');
  const idxPula = tick.indexOf('if (!BOT_NESTE_AMBIENTE) continue;', idxRota);
  assert.ok(idxRota > 0 && idxPula > idxRota && idxPula < tick.indexOf('presenca().processarTick'), 'o tick de UAT não toca as conversas');
  assert.match(tick, /if \(BOT_NESTE_AMBIENTE\) \{\s*try \{\s*presencaNovas = await presenca\(\)\.materializar\(\);/);
  // O genérico nunca trata a conversa da confirmação como fluxo de blocos.
  assert.match(fonte, /!confirmacaoPresenca\.ehExecucaoDaPresenca\(e\)/);
});

test('calendar-webhook: "liberar" exige o segredo, só age em produção e só apaga o evento do próprio deal', () => {
  const fonte = lerFonte(CALENDAR_FILE);
  assert.match(fonte, /const PRESENCA_ATIVA_NESTE_AMBIENTE = SUPABASE_SCHEMA === 'public';/);
  const handler = fonte.slice(fonte.indexOf("if (action === 'liberar')"));
  assert.match(handler.slice(0, 400), /if \(!WEBHOOK_SECRET \|\| req\.headers\['x-webhook-secret'\] !== WEBHOOK_SECRET\)/);
  const liberar = fonte.slice(fonte.indexOf('const liberarHorarioDoDeal'), fonte.indexOf('// ─── Âncora da automação'));
  assert.match(liberar, /if \(!PRESENCA_ATIVA_NESTE_AMBIENTE\) return \{ liberado: false/);
  assert.match(liberar, /deal\.google_calendar_event_id !== eventId/);
  assert.match(liberar, /getTime\(\) <= Date\.now\(\)/, 'reunião que já passou não é apagada');
  assert.match(liberar, /sendUpdates: 'none'/);
  const confirmar = fonte.slice(fonte.indexOf('const confirmarReuniaoRemarcada'), fonte.indexOf('// ─── Liberar o horário'));
  assert.match(confirmar, /if \(!PRESENCA_ATIVA_NESTE_AMBIENTE\) return false;/);
  assert.match(confirmar, /ativas\.confirmacao_reuniao === false/, 'respeita o toggle da "Reunião confirmada"');
  const resync = fonte.slice(fonte.indexOf('const resyncDealMeeting'), fonte.indexOf('// ─── Formatar telefone'));
  assert.match(resync, /&\$\{filtroAntigo\}/, 'CAS no evento antigo: duas notificações não confirmam duas vezes');
  assert.match(resync, /if \(aposRemarcar && lead\)/);
});

test('chatbot autônomo não responde o "1"/"2" de quem está numa confirmação aberta (fail-closed)', () => {
  const fonte = lerFonte(AUTONOMO_FILE);
  assert.match(fonte, /variaveis->>programa=eq\.confirmacao_presenca/);
  const bloco = fonte.slice(fonte.indexOf('const buscarConversasElegiveis'), fonte.indexOf('// ─── Transcript'));
  const trecho = bloco.slice(bloco.indexOf('phonesNaConfirmacaoPresenca'));
  assert.match(trecho, /catch \(e\) \{\s*log\('WARN', 'presenca_check_failed'[^)]*\);\s*return \[\];/);
});

test('Engine: a action liga as travas na ordem segura e só o CEO mexe', () => {
  const fonte = lerFonte(ACTION_FILE);
  assert.match(fonte, /if \(papel !== "ceo"\) return/);
  assert.match(fonte, /ligar \? \[gravarConfig, \(\) => marcarLinha\(true\)\] : \[\(\) => marcarLinha\(false\), gravarConfig\]/);
  assert.match(fonte, /config\.modo === "teste" && config\.testadores\.length === 0/);
  const queries = lerFonte(QUERIES_FILE);
  assert.match(queries, /PRESENCA_CONFIG_PADRAO/, 'leitura fail-closed');
  const fluxos = lerFonte(FLUXOS_QUERIES_FILE);
  assert.match(fluxos, /\.neq\("gatilho", GATILHO_PRESENCA\)/, 'o fluxo não aparece no builder de /fluxos');
});

// ─── Achados da revisão adversarial (19/12) ──────────────────────────────
test('certeza: só "2" inequívoco remarca; "não, vou manter", "sim, estaremos lá" e meio-termo nunca apagam a reunião', () => {
  const k = (t, idioma = 'pt') => cp.interpretarResposta('certeza', t, idioma);
  for (const [t, idioma] of [
    ['Não, vou manter'], ['Não, vamos manter'], ['Não.'], ['Não, não quero remarcar'], ['Sim, estaremos lá'],
    ['1 Confirmo a presença'], ['Yes we will be there', 'en'], ['No', 'en'], ['Mantener la reunión', 'es'],
  ]) {
    assert.equal(k(t, idioma), 1, `"${t}" mantém`);
  }
  for (const [t, idioma] of [
    ['Sim, está confirmado'], ['Si, confirmo', 'es'], ['2 min'], ['nao da pra remarcar'], ['Não quero manter'],
    ['ok'], ['Não, quero remarcar sim'], ['1 sim'], ['quero remarcar? não sei'],
  ]) {
    assert.equal(k(t, idioma), null, `"${t}" fica com a equipe`);
  }
  for (const [t, idioma] of [
    ['2'], ['Sim'], ['Sim, por favor'], ['Sim, quero remarcar'], ['Pode remarcar'], ['2 Preciso remarcar'],
    ['Yes, I want to reschedule', 'en'], ['Sí, quiero reprogramar', 'es'],
  ]) {
    assert.equal(k(t, idioma), 2, `"${t}" remarca`);
  }
});

test('véspera: negação nunca confirma; "não vou estar" pede para remarcar, dúvida fica com a equipe', () => {
  const c = (t, idioma = 'pt') => cp.interpretarResposta('confirmacao', t, idioma);
  for (const t of ['Eu não estarei', 'Não estaremos', 'Não confirmo', 'Não, vou faltar']) assert.equal(c(t), 2, t);
  for (const [t, idioma] of [
    ['Vou confirmar com meu marido'], ['Ainda não sei, te confirmo amanhã'], ['Claro que não'], ['Not sure', 'en'],
    ['1 hora antes vocês mandam o link'], ['pode ser'], ['No'],
  ]) {
    assert.equal(c(t, idioma), null, `"${t}" não confirma`);
  }
  for (const t of ['Confirmo, estaremos no horário', 'Bom dia! Confirmado, obrigada', 'Claro que sim', 'Sim, não vou faltar']) {
    assert.equal(c(t), 1, t);
  }
  assert.equal(c('No', 'es'), 2, 'em espanhol "no" é não');
});

test('duas mensagens seguidas ("não vou conseguir" + "preciso remarcar"): a 2ª não responde à certeza que a família nem leu', async () => {
  const s = cenario();
  s.novoDeal();
  await s.passarAte('2026-12-20T13:05:00Z');
  let primeira;
  s.estado.esperar = async () => { await primeira; };
  primeira = s.responder('Não vou conseguir');
  const segunda = s.responder('Preciso remarcar');
  assert.deepEqual(await primeira, { tratou: true, acao: 'certeza' });
  assert.deepEqual(await segunda, { tratou: true, acao: 'superada' });
  assert.equal(s.estado.liberacoes.length, 0, 'nada liberado');
  assert.equal(s.execDoDeal().variaveis.etapa, cp.ETAPA.CERTEZA);
  assert.equal(s.enviadasPara().filter((m) => m.texto === textoPt('certeza')).length, 1);
});

test('reentrega da Z-API (mesmo id): o "2" já lido não vira resposta à certeza', async () => {
  const s = cenario();
  s.novoDeal();
  await s.passarAte('2026-12-20T13:05:00Z');
  assert.deepEqual(await s.responder('2', TEL, 'z-1'), { tratou: true, acao: 'certeza' });
  assert.deepEqual(await s.responder('2', TEL, 'z-1'), { tratou: true, acao: 'repetida' });
  assert.equal(s.estado.liberacoes.length, 0);
  assert.deepEqual(await s.responder('2', TEL, 'z-2'), { tratou: true, acao: 'remarcada' }, 'resposta nova vale');
});

test('telefone internacional: o "+" manda (Peru não vira Porto Alegre); BR sem 55 é curado só para quem declarou BR', async () => {
  assert.equal(cp.numeroComDdi('+51987654321', 'PE'), '51987654321');
  assert.equal(cp.numeroComDdi('+51987654321', 'BR'), '5551987654321', 'declarou BR: DDD 51 sem o 55');
  assert.equal(cp.numeroComDdi('+28999711222', 'BR'), '5528999711222');
  assert.equal(cp.numeroComDdi('+14155551234', 'US'), '14155551234');
  assert.equal(cp.numeroComDdi('71988887777'), '5571988887777', 'sem "+": legado BR');
  assert.equal(cp.numeroComDdi('+5571988887777', 'BR'), '5571988887777');

  const s = cenario();
  s.novoDeal({ telefone: '+51987654321', pais: 'PE', idioma: 'es' });
  await s.passarAte('2026-12-20T13:05:00Z');
  assert.equal(s.enviadasPara('51987654321').length, 1, 'a véspera vai para o Peru');
  assert.equal(s.enviadasPara('5551987654321').length, 0, 'e nunca para um celular de Porto Alegre');
  assert.deepEqual(await s.responder('1', '51987654321'), { tratou: true, acao: 'confirmada' });

  // A lista de DDDs é a mesma do send-whatsapp (a cura tem de concordar nos dois lugares).
  const fonte = lerFonte(SEND_WHATSAPP_FILE);
  const bloco = fonte.slice(fonte.indexOf('const DDD_VALIDOS'), fonte.indexOf(']);', fonte.indexOf('const DDD_VALIDOS')));
  const doEnvio = [...bloco.matchAll(/'(\d{2})'/g)].map((m) => m[1]).sort();
  assert.deepEqual([...cp.DDD_VALIDOS].sort(), doEnvio);
});

test('motor: número com "+" no envio, falha sem recusa da Z-API conta como incerta, id da mensagem repassado', () => {
  const fonte = lerFonte(ENGINE_FILE);
  const envio = fonte.slice(fonte.indexOf('const ehEnvioIncerto'), fonte.indexOf('// Follow-up 1 de quem remarcou'));
  assert.match(envio, /r\.motivo === 'zapi_falhou' && r\.rejeitado !== true/);
  assert.match(envio, /telefone: `\+\$\{/);
  assert.match(fonte, /return \{ enviado: false, motivo: 'zapi_falhou', rejeitado: resultado\?\.rejeitado === true \};/);
  const tentar = fonte.slice(fonte.indexOf('const tentarPresenca'), fonte.indexOf('// ─── ENTRADA'));
  assert.match(tentar, /messageId: evento\.dedupeKey \|\| null/);
});

test('o CEO arrastou a reunião para outro horário (mesmo evento): a conversa antiga encerra e a nova pergunta pelo horário novo', async () => {
  const s = cenario();
  const deal = s.novoDeal();
  await s.passarAte('2026-12-20T13:05:00Z');
  await s.responder('1');
  assert.equal(deal.reuniao_confirmacao, 'confirmada');
  // Segunda 10h → terça 15h, mesmo evento (relink do Engine).
  deal.reuniao_data = '2026-12-22T18:00:00.000Z';
  await s.passarAte('2026-12-20T13:15:00Z');
  const [antiga, nova] = s.estado.execs;
  assert.equal(nova, undefined, 'terça está fora da janela de 26h: ainda não há conversa nova');
  assert.equal(deal.reuniao_confirmacao_evento, `evt1@${REUNIAO}`, 'o "confirmada" é do horário antigo (o Engine compara)');
  assert.deepEqual(await s.responder('1'), { tratou: false }, 'a conversa do horário antigo não responde mais');
  await s.passarAte('2026-12-21T18:05:00Z');
  assert.equal(antiga.variaveis.motivo_fim, 'reuniao_mudou', 'a antiga encerra calada no passo dela');
  const atual = s.estado.execs.find((e) => e.variaveis.inicio === '2026-12-22T18:00:00.000Z');
  assert.ok(atual, 'o horário novo ganha a sua conversa');
  const vespera = s.enviadasPara().at(-1);
  assert.match(vespera.texto, /terça-feira, 22 de dezembro de 2026, às 15:00h/);
  assert.equal(s.enviadasPara().filter((m) => /meet-strategy/.test(m.texto)).length, 0, 'nada de link na segunda');
});

test('remarcou, agendou de novo e a reconciliação voltou o deal para o evento antigo: sem Follow-up 1', async () => {
  const s = cenario();
  const deal = s.novoDeal();
  s.estado.respostaLiberar = () => ({ liberado: false, motivo: 'sem_url' }); // o horário antigo ficou na agenda
  await s.passarAte('2026-12-20T13:05:00Z');
  await s.responder('2');
  await s.responder('2');
  // resync do calendar-webhook: evento novo, status consumido…
  Object.assign(deal, { google_calendar_event_id: 'evt2', reuniao_data: '2026-12-21T21:00:00.000Z', reuniao_confirmacao: null, reuniao_confirmacao_evento: null });
  await s.passarAte('2026-12-20T13:20:00Z');
  // …e a reconciliação seguinte voltou o deal para o evento antigo.
  Object.assign(deal, { google_calendar_event_id: 'evt1', reuniao_data: REUNIAO });
  await s.passarAte('2026-12-22T15:00:00Z');
  assert.equal(s.estado.followups.length, 0, '"você não agendou" seria mentira');
  assert.equal(s.estado.execs.find((e) => e.variaveis.evento_id === 'evt1').variaveis.motivo_fim, 'reagendou');
});

test('irmãos com o mesmo telefone: o "2" vai para a pergunta em aberto, não para a reunião já confirmada', async () => {
  const s = cenario();
  s.novoDeal({ id: 'deal-a', eventoId: 'evt-a' }); // segunda 10h
  s.novoDeal({ id: 'deal-b', eventoId: 'evt-b', reuniao: '2026-12-21T18:00:00.000Z' }); // segunda 15h
  await s.passarAte('2026-12-20T13:05:00Z');
  assert.deepEqual(await s.responder('1'), { tratou: true, acao: 'confirmada' });
  await s.passarAte('2026-12-20T18:05:00Z');
  assert.deepEqual(await s.responder('2'), { tratou: true, acao: 'certeza' });
  assert.equal(s.execDoDeal('deal-a').variaveis.etapa, cp.ETAPA.CONFIRMADA, 'a reunião confirmada fica como está');
  assert.equal(s.execDoDeal('deal-b').variaveis.etapa, cp.ETAPA.CERTEZA);
});

test('Follow-up 1 pendente com a trava desligada expira: religar semanas depois não manda "você não agendou"', async () => {
  const s = cenario();
  s.novoDeal();
  await s.passarAte('2026-12-20T13:05:00Z');
  await s.responder('2');
  await s.responder('2');
  s.estado.fluxo.ativo = false;
  await s.passarAte('2027-01-10T12:00:00Z');
  s.estado.fluxo.ativo = true;
  await s.passarAte('2027-01-10T13:00:00Z');
  assert.equal(s.estado.followups.length, 0);
  assert.equal(s.execDoDeal().variaveis.motivo_fim, 'followup_expirado');
});

test('lock perdido no meio do passo: não sobrescreve o estado de quem pegou a conversa', async () => {
  const s = cenario();
  s.novoDeal();
  s.estado.respostaEnvio = (m) => {
    if (m.telefone === TEL) {
      const e = s.estado.execs[0];
      e.lock_until = '2099-01-01T00:00:00.000Z'; // outro motor pegou a conversa
      e.variaveis = { ...e.variaveis, marca_do_outro: true };
    }
    return { enviado: true };
  };
  await s.passarAte('2026-12-20T13:05:00Z');
  const e = s.estado.execs[0];
  assert.equal(e.variaveis.marca_do_outro, true, 'o estado do outro ficou');
  assert.equal(e.lock_until, '2099-01-01T00:00:00.000Z', 'e o lock dele também');
  assert.ok(cp.LOCK_MS >= 5 * MIN, 'lock maior que o pior passo (2 envios de 60s + liberar a agenda)');
});

// ─── Promote seletivo (19/12) ─────────────────────────────────────
// O reenvio da "Reunião confirmada" nasceu na develop chamando helpers de
// idioma (#465) que a main ainda não tinha: `node --check` passava e a CF
// quebraria com ReferenceError no primeiro reagendamento. Toda função chamada
// pelos trechos novos do calendar-webhook tem de existir no próprio arquivo.
const NAO_SAO_FUNCOES = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'return', 'async', 'await', 'typeof', 'new', 'function',
  'String', 'Number', 'Boolean', 'Date', 'JSON', 'Object', 'Array', 'Promise', 'Error', 'Math',
  'encodeURIComponent', 'decodeURIComponent', 'parseInt', 'parseFloat', 'isNaN', 'setTimeout',
]);

function corpoDe(fonte, inicio) {
  const de = fonte.indexOf(inicio);
  assert.ok(de >= 0, `trecho não encontrado: ${inicio}`);
  const ate = fonte.indexOf('\n};\n', de);
  assert.ok(ate > de, `fim do trecho não encontrado: ${inicio}`);
  return fonte.slice(de, ate);
}

function definidaNoArquivo(fonte, nome) {
  return new RegExp(`(?:const|let|var|function)\\s+${nome}\\b`).test(fonte)
    || new RegExp(`\\{[^}]*\\b${nome}\\b[^}]*\\}\\s*=\\s*require\\(`).test(fonte);
}

test('calendar-webhook: os trechos da confirmação só chamam funções definidas ou importadas no arquivo', () => {
  const fonte = lerFonte(CALENDAR_FILE);
  const trechos = [
    'const confirmarReuniaoRemarcada = async',
    'const liberarHorarioDoDeal = async',
    'const resyncDealMeeting = async',
  ];
  for (const inicio of trechos) {
    const corpo = corpoDe(fonte, inicio)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '')
      .replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g, "''");
    const chamadas = new Set([...corpo.matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\s*\(/g)].map((m) => m[1]));
    for (const nome of chamadas) {
      if (NAO_SAO_FUNCOES.has(nome)) continue;
      assert.ok(definidaNoArquivo(fonte, nome), `${inicio.split(' ')[1]} chama "${nome}", que não existe no calendar-webhook`);
    }
  }
});

// A 1ª versão da migration usou `COMMENT ON ... IS 'a' || 'b'`: o Postgres só
// aceita texto literal ali, o `db push` da UAT falhou (42601) e a migration
// voltou inteira. Vale para TODAS as migrations (provado em Postgres 17 local).
test('migrations: COMMENT ON nunca concatena texto (só literal)', () => {
  const dir = path.join(RAIZ, 'supabase', 'migrations');
  const concatena = /COMMENT\s+ON\s[^;]*?\bIS\s+E?'(?:[^']|'')*'\s*\|\|/i;
  const culpadas = fs.readdirSync(dir)
    .filter((nome) => nome.endsWith('.sql'))
    .filter((nome) => concatena.test(fs.readFileSync(path.join(dir, nome), 'utf8')));
  assert.deepEqual(culpadas, []);
  assert.ok(concatena.test("COMMENT ON COLUMN t.c IS\n  'a '\n    || 'b';"), 'a regra reconhece o erro');
});
