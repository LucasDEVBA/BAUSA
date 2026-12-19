'use strict';

// ════════════════════════════════════════════════════════════════════════
// GUARD DE INVARIANTE — chatbot de boas-vindas do WhatsApp
// ════════════════════════════════════════════════════════════════════════
//
// O bot fala com pessoas REAIS que ainda não são leads. Este guard trava:
//
//   1. As DUAS travas (linha do bot `ativo` + config `modo`), fail-closed,
//      e o nascimento DESLIGADO na migration.
//   2. "Já é lead nunca entra" e "virou lead no meio → para na hora".
//   3. O roteiro do quadro de 17–18/12: idioma (link → idioma do link; +55 →
//      português; de fora sem link → M1), perfil (pai, atleta, coach,
//      dúvida), card com o link FIXO do idioma, dúvidas frequentes (M8),
//      lembretes só das 9h às 20h, canal 100% automático (M6 sem chamar
//      ninguém), SAIR, fora das opções (M9 → M8 → M6), 48h, equipe assumiu.
//   4. A integração no motor (o bot antes do genérico; tick e resposta
//      genéricos não mexem nas conversas do bot) e no chatbot autônomo.
//
// As conversas rodam de ponta a ponta com um banco em memória.
// Execução local:  node --test tests/
// ════════════════════════════════════════════════════════════════════════

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const RAIZ = path.join(__dirname, '..');
const BOT_FILE = path.join(RAIZ, 'functions', 'fluxo-engine', 'boas-vindas.js');
const ENGINE_FILE = path.join(RAIZ, 'functions', 'fluxo-engine', 'index.js');
const AUTONOMO_FILE = path.join(RAIZ, 'functions', 'chatbot-autonomo', 'index.js');
const MIGRATION_FILE = path.join(RAIZ, 'supabase', 'migrations', '20261211120000_chatbot_boas_vindas.sql');
const MIGRATION_LINKS_FILE = path.join(RAIZ, 'supabase', 'migrations', '20261219150000_links_avaliacao_chatbot.sql');

const bv = require(BOT_FILE);

const lerFonte = (arquivo) => {
  assert.ok(fs.existsSync(arquivo), `Arquivo não encontrado: ${arquivo}`);
  return fs.readFileSync(arquivo, 'utf8');
};

const MIN = 60_000;
const HORA = 60 * MIN;
const TEL = '5571988887777'; // +55: português direto
const FORA = '12025550123'; // EUA: sem link, recebe o M1
const CEO = '5571991461565';
const INICIO = '2026-12-11T13:00:00Z'; // 10h em Brasília

// ─── Banco em memória + relógio controlado ───────────────────────────────
function cenario({
  ativo = true, modo = 'global', testadores = [], leads = [], equipe30d = false, clicaveis = false, inicio = INICIO,
} = {}) {
  let agora = Date.parse(inicio);
  const relogio = () => agora;
  const estado = {
    bot: { id: 'bot-1', ativo, limite_hora: 60 },
    cfg: bv.normalizarConfig({ modo, testadores, teste_acelerado: true, opcoes_clicaveis: clicaveis }),
    leads: new Set(leads.map((t) => String(t).slice(-8))),
    equipe30d,
    equipeDepoisDe: null, // ms: a equipe mandou mensagem neste instante
    contatos: new Map(),
    execucoes: [],
    eventos: [],
    enviadas: [],
    notificacoes: [],
    envioFalha: false,
    leadFalha: false, // a RPC de lead caiu
    falharSalvarSe: null, // (patch) => true faz UMA gravação da execução falhar
    tagFalha: false,
    optoutFalha: false,
    aoEsperar: null, // o que "acontece" enquanto o bot espera uma trava
  };
  let seq = 0;
  const repo = {
    lerBot: async () => estado.bot,
    lerConfig: async () => estado.cfg,
    obterContato: async (telefone, nome) => {
      if (!estado.contatos.has(telefone)) {
        estado.contatos.set(telefone, { id: `c-${telefone}`, externo_id: telefone, nome, tags: [], optin: true, optout_at: null });
      }
      return estado.contatos.get(telefone);
    },
    lerContato: async (id) => [...estado.contatos.values()].find((c) => c.id === id) || null,
    ultimaExecucao: async (botId, contatoId) =>
      estado.execucoes.filter((e) => e.fluxo_id === botId && e.contato_id === contatoId).slice(-1)[0] || null,
    criarExecucao: async ({ botId, contatoId, dedupeKey, variaveis, lockUntil }) => {
      if (estado.execucoes.some((e) => e.fluxo_id === botId && e.contato_id === contatoId && e.dedupe_key === dedupeKey)) {
        return null; // UNIQUE(fluxo_id, contato_id, dedupe_key)
      }
      const e = {
        id: `e-${++seq}`, fluxo_id: botId, contato_id: contatoId, status: 'ativa', dedupe_key: dedupeKey,
        variaveis: { ...variaveis }, lock_until: lockUntil, retomar_em: null, iniciada_em: new Date(agora).toISOString(),
        concluida_em: null,
      };
      estado.execucoes.push(e);
      return { ...e, variaveis: { ...e.variaveis } };
    },
    travarExecucao: async (id, { vencida = false } = {}) => {
      const e = estado.execucoes.find((x) => x.id === id);
      if (!e) return null;
      if (e.lock_until && Date.parse(e.lock_until) > agora) return null;
      if (vencida && !(['ativa', 'aguardando_resposta'].includes(e.status) && e.retomar_em && Date.parse(e.retomar_em) <= agora)) {
        return null;
      }
      e.lock_until = new Date(agora + 2 * MIN).toISOString();
      return { ...e, variaveis: { ...e.variaveis } };
    },
    liberarExecucao: async (id) => {
      estado.execucoes.find((x) => x.id === id).lock_until = null;
    },
    adiarExecucao: async (id, retomarEm) => {
      const e = estado.execucoes.find((x) => x.id === id);
      if (e.lock_until && Date.parse(e.lock_until) > agora) return;
      if (e.retomar_em && Date.parse(e.retomar_em) > agora) return;
      e.retomar_em = retomarEm;
    },
    salvarExecucao: async (id, patch) => {
      if (estado.falharSalvarSe?.(patch)) {
        estado.falharSalvarSe = null;
        throw new Error('timeout supabase');
      }
      const e = estado.execucoes.find((x) => x.id === id);
      Object.assign(e, JSON.parse(JSON.stringify(patch)));
    },
    buscarLead: async (telefone) => {
      if (estado.leadFalha) throw new Error('rpc fora do ar');
      return estado.leads.has(String(telefone).slice(-8)) ? { formSubmissionId: 'fs-1' } : null;
    },
    falouComEquipe: async () => estado.equipe30d,
    equipeFalouDesde: async (_tel, desdeIso) =>
      estado.equipeDepoisDe !== null && estado.equipeDepoisDe > Date.parse(desdeIso),
    entradasUltimaHora: async () => 0,
    marcarOptout: async (id) => {
      if (estado.optoutFalha) throw new Error('fluxo_contatos fora do ar');
      const c = [...estado.contatos.values()].find((x) => x.id === id);
      c.optin = false;
      c.optout_at = new Date(agora).toISOString();
    },
    limparOptout: async (id) => {
      const c = [...estado.contatos.values()].find((x) => x.id === id);
      c.optin = true;
      c.optout_at = null;
    },
    adicionarTag: async (contato, tag) => {
      if (estado.tagFalha) throw new Error('tag quebrou');
      contato.tags = [...new Set([...(contato.tags || []), tag])];
    },
    notificarEquipe: async (n) => {
      estado.notificacoes.push(n);
    },
  };
  const envio = {
    enviar: async (m) => {
      if (estado.envioFalha || estado.falharEnvioSe?.(m)) return { enviado: false, motivo: 'zapi_falhou' };
      estado.enviadas.push(m);
      // listaRecusada: a Z-API recusou a lista e o send-whatsapp mandou texto.
      if (m.opcoes && !estado.semFormato) return { enviado: true, formato: estado.listaRecusada ? 'texto' : 'lista' };
      return { enviado: true };
    },
  };
  const registrarEvento = async (execucaoId, fluxoId, blocoId, tipo, detalhe) => {
    estado.eventos.push({ execucaoId, tipo, detalhe });
  };
  const esperar = async (ms) => {
    agora += ms;
    if (estado.aoEsperar) estado.aoEsperar();
  };
  const bot = bv.criarBot({ repo, envio, registrarEvento, agora: relogio, env: { CEO_WHATSAPP: CEO }, esperar });

  let msgSeq = 0;
  const msg = (texto, telefone = TEL, tipo = 'text') =>
    bot.processarMensagem({ externoId: telefone, texto, nome: 'Fulano', messageId: `m-${++msgSeq}`, tipo });
  const avancar = (ms) => {
    agora += ms;
  };
  const ate = (isoAlvo) => {
    agora = Date.parse(isoAlvo);
  };
  // Simula o tick: entrega ao bot as execuções vencidas, como o rodarTick faz.
  const tick = async () => {
    const vencidas = estado.execucoes.filter(
      (e) => ['ativa', 'aguardando_resposta'].includes(e.status) && e.retomar_em && Date.parse(e.retomar_em) <= agora
        && (!e.lock_until || Date.parse(e.lock_until) <= agora)
    );
    const r = [];
    for (const e of vencidas) r.push(await bot.processarTick({ ...e }));
    return r;
  };
  const exec = () => estado.execucoes[estado.execucoes.length - 1];
  const textos = () => estado.enviadas.filter((m) => m.telefone !== CEO).map((m) => m.texto);
  const ultimo = () => textos().slice(-1)[0];
  const horaBrasilia = () => new Date(agora - 3 * HORA).getUTCHours();
  return { estado, bot, msg, avancar, ate, tick, exec, textos, ultimo, horaBrasilia };
}

const T = bv.TEXTOS;
const LINKS = T.links_avaliacao;

// ─── 1. Travas ───────────────────────────────────────────────────────────

test('gateLiberado: só libera com as DUAS travas ligadas', () => {
  const ligado = { ativo: true };
  const desligado = { ativo: false };
  assert.equal(bv.gateLiberado(ligado, { modo: 'global' }, false), true);
  assert.equal(bv.gateLiberado(desligado, { modo: 'global' }, false), false, 'linha do bot desligada barra tudo');
  assert.equal(bv.gateLiberado(ligado, { modo: 'desligado' }, true), false, 'modo desligado barra até testador');
  assert.equal(bv.gateLiberado(ligado, { modo: 'teste' }, false), false, 'teste: quem não é testador fica de fora');
  assert.equal(bv.gateLiberado(ligado, { modo: 'teste' }, true), true);
  assert.equal(bv.gateLiberado(null, { modo: 'global' }, true), false, 'sem linha do bot = desligado');
  assert.equal(bv.gateLiberado(ligado, null, true), false, 'sem config = desligado');
});

test('normalizarConfig: lixo vira desligado (fail-closed)', () => {
  for (const bruto of [null, undefined, 'x', 42, {}, { modo: 'GLOBAL' }, { modo: 'ligado' }]) {
    const valor = typeof bruto === 'string' ? JSON.stringify(bruto) : bruto;
    assert.equal(bv.normalizarConfig(valor).modo, 'desligado', `config ${JSON.stringify(bruto)} deve desligar`);
  }
  assert.equal(bv.normalizarConfig({ modo: 'global' }).modo, 'global');
});

test('ehTestador: número inteiro (aceita sem o 9º dígito), e só no modo teste', () => {
  const cfg = { modo: 'teste', testadores: ['+55 (71) 99146-1565'] };
  assert.equal(bv.ehTestador(cfg, '5571991461565'), true);
  assert.equal(bv.ehTestador(cfg, '557191461565'), true, 'sem o nono dígito');
  assert.equal(bv.ehTestador({ modo: 'teste', testadores: ['71991461565'] }, '5571991461565'), true, 'sem DDI');
  assert.equal(bv.ehTestador(cfg, '5511991461565'), false, 'mesmo final, outro DDD = estranho');
  assert.equal(bv.ehTestador(cfg, '5511988887777'), false);
  assert.equal(bv.ehTestador({ modo: 'teste', testadores: [] }, '5571991461565'), false);
  assert.equal(bv.ehTestador({ ...cfg, modo: 'global' }, '5571991461565'), false, 'no global a lista não vale');
});

test('migration: bot e config nascem DESLIGADOS e a busca de lead é só do service_role', () => {
  const sql = lerFonte(MIGRATION_FILE);
  assert.match(sql, /'boas_vindas',\s*'\{\}'::jsonb,\s*FALSE,/, 'a linha do bot nasce com ativo = FALSE');
  assert.match(sql, /"modo":"desligado"/, 'a config nasce desligada');
  assert.match(sql, /ON CONFLICT \(chave\) DO NOTHING/, 'nunca sobrescreve a config de produção');
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.chatbot_buscar_lead\(TEXT\) FROM PUBLIC, anon, authenticated/);
  assert.match(sql, /fs\.guardian_whatsapp,/);
  assert.match(sql, /fs\.guardian_whatsapp_2,/, '2º responsável do formulário também é lead');
  assert.match(sql, /fs\.athlete_whatsapp,/);
  assert.match(sql, /r\.telefone_alternativo/, 'telefone alternativo do responsável também conta');
});

test('bot desligado não envia nada nem cria contato', async () => {
  const c = cenario({ ativo: false });
  const r = await c.msg('Oi, quero saber mais');
  assert.equal(r.tratou, false);
  assert.equal(c.estado.enviadas.length, 0);
  assert.equal(c.estado.contatos.size, 0, 'gate vem antes de qualquer escrita');
});

test('modo teste: só o número da lista conversa com o bot', async () => {
  const c = cenario({ modo: 'teste', testadores: ['5571977776666'] });
  assert.equal((await c.msg('Oi')).tratou, false, 'número fora da lista é ignorado');
  const r = await c.msg('Oi', '5571977776666');
  assert.equal(r.tratou, true);
  assert.equal(c.estado.enviadas.length, 1);
});

// ─── 2. Lead nunca entra / para na hora ──────────────────────────────────

test('quem já é lead não entra', async () => {
  const c = cenario({ leads: [TEL] });
  const r = await c.msg('Olá, tudo bem?');
  assert.equal(r.tratou, false);
  assert.equal(r.motivo, 'ja_e_lead');
  assert.equal(c.estado.enviadas.length, 0);
});

test('quem falou com a equipe nos últimos 30 dias não entra', async () => {
  const c = cenario({ equipe30d: true });
  const r = await c.msg('Olá');
  assert.equal(r.tratou, false);
  assert.equal(c.estado.enviadas.length, 0);
});

test('virou lead no meio do caminho: o lembrete NÃO sai e a conversa fecha', async () => {
  const c = cenario();
  await c.msg('Olá, quero saber mais');
  await c.msg('1');
  assert.equal(c.exec().variaveis.etapa, 'card_enviado');
  const antes = c.estado.enviadas.length;
  c.estado.leads.add(TEL.slice(-8)); // preencheu o formulário
  c.avancar(24 * HORA + MIN);
  await c.tick();
  assert.equal(c.estado.enviadas.length, antes, 'nenhuma mensagem depois de virar lead');
  assert.equal(c.exec().variaveis.motivo_fim, 'virou_lead');
  assert.ok(c.estado.eventos.some((e) => e.tipo === 'lead_criado'));
});

test('uma conversa por contato: mensagem repetida e entrada dupla não duplicam o bot', async () => {
  const c = cenario();
  await c.bot.processarMensagem({ externoId: TEL, texto: 'Oi', nome: 'X', messageId: 'dup' });
  await c.bot.processarMensagem({ externoId: TEL, texto: 'Oi', nome: 'X', messageId: 'dup' });
  assert.equal(c.estado.execucoes.length, 1);
  assert.equal(c.estado.enviadas.length, 1, 'a mesma mensagem (retry do webhook) não gera 2 respostas');
});

test('identificador com cara de LID ou curto demais não entra', async () => {
  const c = cenario();
  assert.equal((await c.msg('Oi', '123456789012345')).tratou, false);
  assert.equal((await c.msg('Oi', '12345')).tratou, false);
  assert.equal(c.estado.enviadas.length, 0);
});

test('o número do CEO nunca conversa com o bot (fora do modo teste)', async () => {
  const c = cenario();
  const r = await c.msg('Oi', CEO);
  assert.equal(r.tratou, false);
});

// ─── 3. Roteiro do quadro (17–18/12) ─────────────────────────────────────

test('caminho feliz PT: M2 com boas-vindas → card com o link fixo → M4 → "agora não" → M7 + nutrição', async () => {
  const c = cenario();
  await c.msg(T.entradas.instagram.pt);
  assert.equal(c.exec().variaveis.idioma, 'pt');
  assert.equal(c.exec().variaveis.origem, 'instagram');
  assert.equal(c.textos()[0], bv.montarM2('pt', false));
  assert.ok(c.textos()[0].startsWith('Boas-vindas à Bolsa Atleta USA 🦅'), 'sem o M1, o M2 abre com as boas-vindas');
  assert.match(
    c.textos()[0],
    /1 Sou pai, mãe ou responsável\n2 Sou atleta\n3 Sou coach ou represento uma instituição\n4 Tenho uma dúvida$/,
  );

  await c.msg('1');
  const m3 = c.estado.enviadas[1];
  assert.equal(m3.texto, bv.montarM3('pt', 'pai'));
  assert.ok(m3.texto.startsWith('Que bom falar com você.\n\nMuitas famílias'), 'M3 do pai/mãe');
  assert.ok(m3.texto.endsWith(T.pt.m3_depois), 'termina oferecendo as dúvidas');
  assert.deepEqual(
    { url: m3.card.url, titulo: m3.card.titulo, descricao: m3.card.descricao },
    { url: 'https://bolsaatletausa.com/avaliacao', titulo: 'Iniciar Avaliação Estratégica', descricao: 'Bolsa Atleta USA' },
  );
  assert.ok(m3.texto.includes(m3.card.url), 'o link precisa estar no texto para o card ser clicável');

  c.avancar(23 * HORA);
  await c.tick();
  assert.equal(c.estado.enviadas.length, 2, 'nada antes de 24h');
  c.avancar(HORA + MIN);
  assert.deepEqual(await c.tick(), ['m4']);
  assert.equal(c.textos()[2], bv.montarM4('pt'));
  assert.ok(c.textos()[2].startsWith('Olá! Aqui é da *Bolsa Atleta USA*.'));
  assert.match(c.textos()[2], /1 Tenho uma dúvida\n2 Agora não$/);

  await c.msg('2');
  assert.equal(c.textos()[3], T.pt.m7);
  assert.deepEqual(c.estado.contatos.get(TEL).tags, ['nutricao']);
  assert.equal(c.exec().status, 'concluida');
  assert.equal(c.estado.notificacoes.length, 0);
});

test('todo card leva um dos 3 links fixos — nenhum dado do contato na URL', async () => {
  const fixos = new Set(Object.values(LINKS));
  assert.deepEqual(LINKS, {
    pt: 'https://bolsaatletausa.com/avaliacao',
    en: 'https://bolsaatletausa.com/evaluation',
    es: 'https://bolsaatletausa.com/evaluacion',
  });
  for (const [entrada, idioma] of [[T.entradas.site.pt, 'pt'], [T.entradas.site.en, 'en'], [T.entradas.site.es, 'es']]) {
    const c = cenario();
    await c.msg(entrada, FORA);
    await c.msg('2', FORA);
    c.avancar(24 * HORA + MIN);
    await c.tick();
    const cards = c.estado.enviadas.filter((m) => m.card);
    assert.equal(cards.length, 2);
    for (const m of cards) {
      assert.ok(fixos.has(m.card.url), `card com link fora dos fixos: ${m.card.url}`);
      assert.equal(m.card.url, LINKS[idioma]);
      assert.doesNotMatch(m.texto, /\/l\/|utm_|\d{8,}/, 'sem link por conversa, sem UTM, sem telefone');
    }
  }
});

test('sem resposta ao M4: M5 três dias depois e fim', async () => {
  const c = cenario();
  await c.msg('Olá');
  await c.msg('2');
  c.avancar(24 * HORA + MIN);
  await c.tick();
  c.avancar(72 * HORA + MIN);
  assert.deepEqual(await c.tick(), ['m5']);
  assert.equal(c.ultimo(), bv.montarM5('pt'));
  assert.ok(c.ultimo().endsWith('Equipe *Bolsa Atleta USA*'));
  assert.equal(c.exec().variaveis.motivo_fim, 'sem_resposta_final');
  c.avancar(10 * 24 * HORA);
  assert.deepEqual(await c.tick(), [], 'depois do M5 não sai mais nada');
});

test('idioma: link de entrada manda; sem link, +55 é português e número de fora recebe o M1', async () => {
  // +55 escrevendo em inglês, sem link: português (regra do CEO).
  const br = cenario();
  await br.msg('Hi, I would like information');
  assert.equal(br.exec().variaveis.idioma, 'pt');
  assert.equal(br.textos()[0], bv.montarM2('pt', false));

  // +55 com o link em espanhol: espanhol.
  const brEs = cenario();
  await brEs.msg(T.entradas.anuncio.es);
  assert.equal(brEs.textos()[0], bv.montarM2('es', false));
  assert.ok(brEs.textos()[0].startsWith('Te damos la bienvenida a BAU Global 🦅'));

  // Número de fora com o link em inglês: inglês, sem M1.
  const en = cenario();
  await en.msg(T.entradas.instagram.en, FORA);
  assert.equal(en.textos()[0], bv.montarM2('en', false));
  await en.msg('2', FORA);
  assert.ok(en.textos()[1].startsWith('Great to hear from you.'));
  assert.equal(en.estado.enviadas[1].card.titulo, 'Start Strategic Assessment');
  assert.equal(en.estado.enviadas[1].card.descricao, 'BAU Global');

  // Número de fora sem link, mesmo escrevendo em português: M1.
  const fora = cenario();
  await fora.msg('Olá, quero saber mais', FORA);
  assert.equal(fora.textos()[0], bv.montarM1());
  assert.ok(fora.textos()[0].startsWith('Boas-vindas à Bolsa Atleta USA 🦅'));
  await fora.msg('1', FORA);
  assert.equal(fora.textos()[1], bv.montarM2('pt', true));
  assert.ok(fora.textos()[1].startsWith('Perfeito.\n\nTrabalhamos com cerca de 40 boarding schools'), 'depois do M1, "Perfeito."');

  const es = cenario();
  await es.msg('👋', FORA);
  await es.msg('3', FORA);
  assert.equal(es.textos()[1], bv.montarM2('es', true));
});

test('M1 sem resposta válida: resposta que deixa o idioma claro segue nele', async () => {
  const c = cenario();
  await c.msg('👋', FORA);
  c.avancar(MIN);
  await c.msg('Hello! I would like to know more', FORA);
  assert.equal(c.exec().variaveis.idioma, 'en');
  assert.equal(c.ultimo(), bv.montarM2('en', true));
});

test('coach/instituição: recebe o e-mail do fundador, sem card, sem lembrete — o bot encerra', async () => {
  const c = cenario();
  await c.msg('Olá');
  await c.msg('3');
  assert.equal(c.ultimo(), T.pt.m3_coach);
  assert.equal(c.estado.enviadas[1].card, null, 'coach não recebe card');
  assert.equal(c.exec().variaveis.perfil, 'coach');
  assert.equal(c.exec().variaveis.motivo_fim, 'coach');
  assert.deepEqual(c.estado.contatos.get(TEL).tags, ['coach']);
  c.avancar(5 * 24 * HORA);
  assert.deepEqual(await c.tick(), [], 'nenhum lembrete');
  const r = await c.msg('Obrigado! Vou mandar o e-mail');
  assert.equal(r.tratou, false, 'conversa do bot encerrada de vez');
  assert.equal(c.estado.enviadas.length, 2);
});

test('dúvidas frequentes (M8): menu, resposta com card e "1" para ver outras', async () => {
  const c = cenario();
  await c.msg('Olá');
  await c.msg('4');
  assert.equal(c.ultimo(), bv.montarM8('pt'));
  assert.match(c.ultimo(), /^Claro\. Estas são as dúvidas mais comuns:\n\n1 Como funciona o processo\?/);
  assert.equal(c.exec().variaveis.etapa, 'duvidas');
  assert.equal(c.exec().variaveis.perfil, 'duvida');

  await c.msg('5');
  const resposta = c.estado.enviadas.slice(-1)[0];
  assert.equal(resposta.texto, bv.montarRespostaDuvida('pt', 'investimento'));
  assert.ok(resposta.texto.startsWith('O investimento é um dos pilares do nosso *Método S.A.F.E.®*'));
  assert.ok(resposta.texto.endsWith(T.pt.m8_depois));
  assert.equal(resposta.card.url, LINKS.pt);
  assert.equal(c.exec().variaveis.etapa, 'card_enviado');

  await c.msg('1');
  assert.equal(c.ultimo(), bv.montarM8('pt'), '"1" depois da resposta reabre o menu');
  await c.msg('Qual a idade ideal?');
  assert.equal(c.ultimo(), bv.montarRespostaDuvida('pt', 'idade'), 'o texto da opção também vale');
  assert.deepEqual(c.exec().variaveis.duvidas_vistas, ['investimento', 'idade']);

  await c.msg('E quanto custa a viagem?');
  assert.equal(c.ultimo(), bv.montarRespostaDuvida('pt', 'investimento'), 'tema reconhecido vai direto à resposta');
  assert.equal(c.estado.notificacoes.length, 0);
});

test('o lembrete conta do ÚLTIMO card: quem tirou dúvida recebe o M4 24h depois da resposta', async () => {
  const c = cenario();
  await c.msg('Olá');
  await c.msg('1'); // M3 às 10h
  c.avancar(5 * HORA);
  await c.msg('Como funcionam as bolsas?'); // resposta com card às 15h
  c.avancar(19 * HORA + MIN); // 24h depois do M3, só 19h depois da resposta
  assert.deepEqual(await c.tick(), []);
  c.avancar(5 * HORA);
  assert.deepEqual(await c.tick(), ['m4']);
  await c.msg('1'); // "Tenho uma dúvida" no M4
  assert.equal(c.ultimo(), bv.montarM8('pt'));
});

test('menu de dúvidas aberto e sem escolha: o lembrete devido sai mesmo assim', async () => {
  const c = cenario();
  await c.msg('Olá');
  await c.msg('2'); // card
  c.avancar(MIN);
  await c.msg('tenho uma dúvida'); // abre o M8 e não escolhe
  assert.equal(c.exec().variaveis.etapa, 'duvidas');
  c.avancar(24 * HORA);
  assert.deepEqual(await c.tick(), ['m4']);
});

test('fora das opções: 1ª vez M9, 2ª vez M8 (dúvidas), 3ª vez M6 e encerra — sem chamar ninguém', async () => {
  const c = cenario();
  await c.msg('Olá');
  c.avancar(MIN);
  await c.msg('não sei');
  assert.equal(c.ultimo(), bv.montarM9('perfil', 'pt'));
  assert.ok(c.ultimo().startsWith(T.pt.m9));
  assert.match(c.ultimo(), /1 Sou pai, mãe ou responsável/);
  c.avancar(MIN);
  await c.msg('hein');
  assert.equal(c.ultimo(), bv.montarM8('pt'), '2ª vez mostra as dúvidas');
  c.avancar(MIN);
  await c.msg('ahn?');
  assert.equal(c.ultimo(), bv.montarM6('pt'), '3ª vez: M6');
  assert.equal(c.estado.enviadas.slice(-1)[0].card.url, LINKS.pt, 'o M6 leva o card da avaliação');
  assert.equal(c.exec().status, 'concluida');
  assert.equal(c.exec().variaveis.motivo_fim, 'fora_das_opcoes');
  assert.equal(c.estado.notificacoes.length, 0);
  assert.ok(!c.estado.enviadas.some((m) => m.telefone === CEO), 'o CEO não é chamado');
  const r = await c.msg('oi?');
  assert.equal(r.tratou, false, 'depois do M6 de encerramento o bot não volta');
});

test('mensagem em rajada logo depois da pergunta não vira M9', async () => {
  const c = cenario();
  await c.msg('Olá');
  await c.msg('tudo bem?'); // mesma rajada, segundos depois
  assert.equal(c.estado.enviadas.length, 1);
});

test('pedir atendente: M6 automático com o card, a conversa segue e ninguém é chamado', async () => {
  const c = cenario();
  await c.msg('Olá');
  await c.msg('quero falar com alguém');
  assert.equal(c.ultimo(), bv.montarM6('pt'));
  assert.ok(c.ultimo().startsWith('Por aqui, as respostas são automáticas.'));
  assert.equal(c.exec().status, 'ativa', 'não existe mais "handoff"');
  assert.ok(c.exec().variaveis.pediu_atendimento_em, 'conta no funil');
  assert.equal(c.estado.notificacoes.length, 0);
  assert.ok(!c.estado.enviadas.some((m) => m.telefone === CEO));
  await c.msg('1');
  assert.equal(c.ultimo(), bv.montarM8('pt'), 'o "1" do M6 abre as dúvidas');
});

test('pedido de atendente já na primeira mensagem (+55): M6 direto', async () => {
  const c = cenario();
  await c.msg('Quero falar com um atendente');
  assert.equal(c.textos()[0], bv.montarM6('pt'));
  c.avancar(24 * HORA + MIN);
  assert.deepEqual(await c.tick(), ['m4'], 'o card do M6 também ganha lembrete');
});

test('SAIR / STOP / SALIR → M10 no idioma da conversa; "ok" depois mantém o descadastro', async () => {
  const c = cenario();
  await c.msg(T.entradas.site.en, FORA);
  await c.msg('STOP', FORA);
  assert.equal(c.ultimo(), T.en.m10);
  assert.ok(c.estado.contatos.get(FORA).optout_at, 'opt-out gravado');
  c.avancar(MIN);
  for (const t of ['ok', 'Thanks!', '👍', 'stop']) {
    const r = await c.msg(t, FORA);
    assert.equal(r.acao, 'optout_mantido', `"${t}" não retoma`);
  }
  assert.equal(c.estado.enviadas.length, 2, 'nada sai depois do SAIR');
  assert.ok(c.estado.contatos.get(FORA).optout_at, 'segue descadastrado');
  c.avancar(10 * 24 * HORA);
  assert.deepEqual(await c.tick(), [], 'nenhum lembrete');

  const m1 = cenario();
  await m1.msg('👋', FORA);
  await m1.msg('salir', FORA);
  assert.equal(m1.ultimo(), T.es.m10, 'sem idioma escolhido: o da palavra (SALIR = espanhol)');
  const pt = cenario();
  await pt.msg('👋', FORA);
  await pt.msg('SAIR', FORA);
  assert.equal(pt.ultimo(), T.pt.m10);
  const en = cenario();
  await en.msg('👋', FORA);
  await en.msg('cancelar', FORA);
  assert.equal(en.ultimo(), T.en.m10, 'palavra dos dois idiomas, sem sinal: inglês');
});

test('o M10 promete a volta: escrever de novo depois do SAIR retoma, sem lembretes', async () => {
  const c = cenario();
  await c.msg('Olá');
  await c.msg('1');
  await c.msg('sair');
  assert.equal(c.exec().variaveis.motivo_fim, 'sair');
  c.avancar(20 * 24 * HORA);
  const r = await c.msg('Oi, mudei de ideia. Quanto custa?');
  assert.equal(r.acao, 'm8_resposta');
  assert.equal(c.ultimo(), bv.montarRespostaDuvida('pt', 'investimento'));
  const contato = c.estado.contatos.get(TEL);
  assert.equal(contato.optout_at, null, 'descadastro desfeito porque a pessoa voltou');
  assert.equal(contato.optin, true);
  assert.equal(c.exec().variaveis.optout_em, null, 'o autônomo deixa de tratar como SAIR');
  assert.notEqual(c.exec().variaveis.motivo_fim, 'sair');
  const antes = c.estado.enviadas.length;
  c.avancar(5 * 24 * HORA);
  await c.tick();
  assert.equal(c.estado.enviadas.length, antes, 'quem já pediu SAIR não recebe M4/M5');
});

test('depois do SAIR, quem virou lead não é retomado pelo bot', async () => {
  const c = cenario();
  await c.msg('Olá');
  await c.msg('sair');
  c.estado.leads.add(TEL.slice(-8));
  c.avancar(HORA);
  const antes = c.estado.enviadas.length;
  const r = await c.msg('Preenchi o formulário, e agora?');
  assert.equal(r.acao, 'virou_lead');
  assert.equal(c.estado.enviadas.length, antes);
  assert.ok(c.estado.contatos.get(TEL).optout_at, 'o descadastro fica como estava');
});

test('48h sem responder a pergunta → abandono silencioso', async () => {
  const c = cenario();
  await c.msg('Olá');
  c.avancar(48 * HORA + MIN);
  await c.tick();
  assert.equal(c.exec().status, 'abandonada');
  assert.equal(c.estado.enviadas.length, 1, 'abandono não manda mensagem');
});

test('depois do card, "ok obrigado" fica sem resposta; dúvida abre o M8', async () => {
  const c = cenario();
  await c.msg('Olá');
  await c.msg('2');
  c.avancar(MIN);
  await c.msg('ok, obrigado');
  assert.equal(c.estado.enviadas.length, 2);
  await c.msg('Vocês atendem no Rio?');
  assert.equal(c.ultimo(), bv.montarM8('pt'));
});

test('áudio: numa pergunta conta como fora das opções; depois do card recebe o M6 uma vez', async () => {
  const c = cenario();
  await c.msg('Olá');
  c.avancar(MIN);
  const r1 = await c.msg('', TEL, 'audio');
  assert.equal(r1.acao, 'm9');
  await c.msg('2');
  c.avancar(MIN);
  const r2 = await c.msg('', TEL, 'audio');
  assert.equal(r2.acao, 'm6');
  assert.equal(c.ultimo(), bv.montarM6('pt'));
  const r3 = await c.msg('', TEL, 'audio');
  assert.equal(r3.acao, 'midia_ignorada', 'o M6 não se repete a cada áudio');
  assert.equal(c.estado.notificacoes.length, 0);
});

test('a equipe respondeu por fora: o bot sai de cena sem mandar lembrete', async () => {
  const c = cenario();
  await c.msg('Olá');
  await c.msg('1');
  c.avancar(30 * MIN);
  c.estado.equipeDepoisDe = Date.parse(INICIO) + 30 * MIN;
  c.avancar(24 * HORA);
  await c.tick();
  assert.equal(c.estado.enviadas.length, 2, 'sem M4');
  assert.equal(c.exec().variaveis.motivo_fim, 'equipe_assumiu');
});

test('lembrete que perdeu a hora (bot desligado) não sai atrasado', async () => {
  const c = cenario();
  await c.msg('Olá');
  await c.msg('1');
  c.estado.bot.ativo = false;
  c.avancar(24 * HORA + MIN);
  await c.tick();
  assert.equal(c.estado.enviadas.length, 2, 'desligado: nada sai');
  c.avancar(2 * 24 * HORA);
  await c.tick();
  c.estado.bot.ativo = true;
  c.avancar(HORA);
  await c.tick();
  assert.equal(c.estado.enviadas.length, 2, 'religado dias depois: o M4 velho não sai');
  assert.equal(c.exec().variaveis.motivo_fim, 'atrasado');
});

test('Z-API fora no lembrete: adia e tenta de novo, sem perder a conversa', async () => {
  const c = cenario();
  await c.msg('Olá');
  await c.msg('1');
  c.estado.envioFalha = true;
  c.avancar(24 * HORA + MIN);
  assert.deepEqual(await c.tick(), ['adiado']);
  c.estado.envioFalha = false;
  c.avancar(31 * MIN);
  assert.deepEqual(await c.tick(), ['m4']);
});

test('testador recomeça com #reiniciar e roda com prazos acelerados', async () => {
  const c = cenario({ modo: 'teste', testadores: [TEL] });
  await c.msg('Olá');
  await c.msg('1');
  c.avancar(3 * MIN + 1);
  assert.deepEqual(await c.tick(), ['m4'], 'lembrete de 24h vira 3 min no teste');
  await c.msg('#reiniciar');
  assert.equal(c.estado.execucoes.length, 2);
  assert.equal(c.ultimo(), bv.montarM2('pt', false));
});

const ateOFim = async (c, telefone = TEL) => {
  await c.msg('Olá', telefone);
  await c.msg('2', telefone);
  c.avancar(24 * HORA + MIN);
  await c.tick();
  c.avancar(72 * HORA + MIN);
  await c.tick();
  assert.equal(c.exec().variaveis.motivo_fim, 'sem_resposta_final');
  c.avancar(2 * HORA);
};

test('quem já recebeu o link e só agradece numa pergunta: silêncio, sem M9 → M8 → M6', async () => {
  const c = cenario();
  await ateOFim(c);
  await c.msg('Vou conversar com meu marido'); // reabre no M8
  assert.equal(c.ultimo(), bv.montarM8('pt'));
  const antes = c.estado.enviadas.length;
  for (const t of ['ok', 'obrigado', 'ta bom']) {
    c.avancar(MIN);
    const r = await c.msg(t);
    assert.equal(r.acao, 'cortesia_ignorada', `"${t}"`);
  }
  assert.equal(c.estado.enviadas.length, antes, 'nenhuma mensagem do bot para agradecimento');
  assert.notEqual(c.exec().variaveis.motivo_fim, 'fora_das_opcoes');
});

test('pedido de atendente repetido no mesmo dia não gera outro M6', async () => {
  const c = cenario();
  await c.msg('Olá');
  await c.msg('quero falar com um atendente');
  const antes = c.estado.enviadas.length;
  for (let i = 0; i < 3; i++) {
    c.avancar(MIN);
    const r = await c.msg('Quero falar com uma pessoa');
    assert.equal(r.acao, 'pedido_repetido');
  }
  assert.equal(c.estado.enviadas.length, antes);
  c.avancar(25 * HORA);
  await c.tick(); // M4
  c.avancar(HORA);
  const r = await c.msg('Quero falar com uma pessoa');
  assert.equal(r.acao, 'm6', 'no dia seguinte o M6 pode sair de novo');
});

test('no lembrete (M4), "quanto custa?" vai direto à resposta', async () => {
  const c = cenario();
  await c.msg('Olá');
  await c.msg('1');
  c.avancar(24 * HORA + MIN);
  await c.tick();
  assert.equal(c.exec().variaveis.etapa, 'lembrete_24h');
  const r = await c.msg('quanto custa?');
  assert.equal(r.acao, 'm8_resposta');
  assert.equal(c.ultimo(), bv.montarRespostaDuvida('pt', 'investimento'));
});

test('na pergunta do perfil, "quanto custa?" vai direto à resposta', async () => {
  const c = cenario();
  await c.msg('Olá');
  c.avancar(MIN);
  await c.msg('Quanto custa?');
  assert.equal(c.ultimo(), bv.montarRespostaDuvida('pt', 'investimento'));
});

test('depois de uma resposta, outro número do menu vai direto à resposta; "1" reabre o menu', async () => {
  const c = cenario();
  await c.msg('Olá');
  await c.msg('4'); // menu
  await c.msg('2'); // escolas
  c.avancar(MIN);
  await c.msg('5');
  assert.equal(c.ultimo(), bv.montarRespostaDuvida('pt', 'investimento'));
  await c.msg('1');
  assert.equal(c.ultimo(), bv.montarM8('pt'));
});

test('+55 que escreve "Hi! Vi o anúncio" sem vir de link conversa em português', async () => {
  const c = cenario();
  await c.msg('Hi! Vi o anúncio de vocês');
  assert.equal(c.exec().variaveis.idioma, 'pt');
  assert.equal(c.exec().variaveis.idioma_origem, 'ddi');
});

// ─── 3c. Conversas gravadas pela versão anterior ─────────────────────────

const conversaAntiga = (c, variaveis, status = 'aguardando_resposta', concluida = null) => {
  const e = c.exec();
  e.status = status;
  e.concluida_em = concluida;
  e.retomar_em = status === 'concluida' ? null : new Date(Date.parse(INICIO) + 10 * HORA).toISOString();
  e.variaveis = { programa: 'boas_vindas', invalidas: 0, ...variaveis };
  e.lock_until = null;
};

test('versão anterior: na pergunta do perfil, o "3" (era "Quero saber mais") abre as dúvidas, nunca o coach', async () => {
  const c = cenario();
  await c.msg('Olá');
  conversaAntiga(c, { idioma: 'pt', etapa: 'perfil', ultimo_envio_at: INICIO });
  c.avancar(HORA);
  await c.msg('3');
  assert.equal(c.ultimo(), bv.montarM8('pt'));
  assert.notEqual(c.exec().variaveis.motivo_fim, 'coach');
});

test('versão anterior: quem disse "agora não" e volta com dúvida recebe a resposta, mas nenhum lembrete', async () => {
  const c = cenario();
  await c.msg('Olá');
  const fim = new Date(Date.parse(INICIO) - 2 * 24 * HORA).toISOString();
  conversaAntiga(c, {
    idioma: 'pt', perfil: 'pai', etapa: 'lembrete_24h', motivo_fim: 'agora_nao', card_em: fim, lembrete1_em: fim,
    ultimo_envio_at: fim,
  }, 'concluida', fim);
  const r = await c.msg('quanto custa?');
  assert.equal(r.acao, 'm8_resposta');
  const antes = c.estado.enviadas.length;
  c.avancar(5 * 24 * HORA);
  await c.tick();
  assert.equal(c.estado.enviadas.length, antes, '"agora não" vale também para conversas antigas');
});

test('versão anterior: quem já recebeu o M4 e tira uma dúvida não recebe o M4 de novo', async () => {
  const c = cenario();
  await c.msg('Olá');
  const m4 = new Date(Date.parse(INICIO) - HORA).toISOString();
  conversaAntiga(c, {
    idioma: 'pt', perfil: 'pai', etapa: 'lembrete_24h', card_em: INICIO, lembrete1_em: m4, ultimo_envio_at: m4,
  });
  await c.msg('1');
  await c.msg('5');
  c.avancar(24 * HORA + MIN);
  const r = await c.tick();
  assert.notDeepEqual(r, ['m4']);
  assert.ok(!c.textos().some((t) => t === bv.montarM4('pt')), 'M4 não se repete');
  c.avancar(48 * HORA); // 72h depois do último card
  assert.deepEqual(await c.tick(), ['m5']);
  assert.equal(c.ultimo(), bv.montarM5('pt'), 'segue para o M5');
});

test('versão anterior: card sem "ultimo_card_em" — abrir o menu não perde o M4', async () => {
  const c = cenario();
  await c.msg('Olá');
  conversaAntiga(c, { idioma: 'pt', perfil: 'atleta', etapa: 'card_enviado', card_em: INICIO, ultimo_envio_at: INICIO }, 'ativa');
  c.avancar(HORA);
  await c.msg('Tenho uma dúvida');
  assert.equal(c.ultimo(), bv.montarM8('pt'));
  c.avancar(23 * HORA + MIN);
  assert.deepEqual(await c.tick(), ['m4']);
});

test('normalizarLegado: deduz os lembretes da versão anterior e não mexe nas conversas novas', () => {
  assert.deepEqual(
    (({ versao, lembretes, sem_lembretes }) => ({ versao, lembretes, sem_lembretes }))(
      bv.normalizarLegado({ lembrete1_em: 'x', lembrete2_em: 'y', card_em: 'z' })),
    { versao: 1, lembretes: 2, sem_lembretes: true },
  );
  assert.equal(bv.normalizarLegado({ card_em: 'a', lembrete1_em: 'b' }).ultimo_card_em, 'b');
  const nova = { versao: 2, lembretes: 0 };
  assert.equal(bv.normalizarLegado(nova), nova);
});

// ─── 3b. Janela dos lembretes (9h–20h de Brasília) ───────────────────────

test('card às 21h: o M4 não sai às 21h do dia seguinte — espera as 9h', async () => {
  const c = cenario({ inicio: '2026-12-12T00:00:00Z' }); // 21h de 11/12 em Brasília
  await c.msg('Olá');
  await c.msg('1');
  assert.equal(c.exec().variaveis.vence_em, '2026-12-13T12:00:00.000Z', 'agendado para 9h de 13/12');
  c.avancar(24 * HORA + MIN);
  assert.deepEqual(await c.tick(), [], 'nada às 21h');
  c.ate('2026-12-13T12:02:00Z');
  assert.deepEqual(await c.tick(), ['m4']);
  assert.equal(c.horaBrasilia(), 9);
});

test('tick que cai depois das 20h empurra o lembrete para as 9h (sem contar como atraso)', async () => {
  const c = cenario({ inicio: '2026-12-11T22:58:00Z' }); // 19h58 em Brasília
  await c.msg('Olá');
  await c.msg('1');
  c.ate('2026-12-12T23:01:00Z'); // 20h01 do dia seguinte
  assert.deepEqual(await c.tick(), ['fora_da_janela']);
  assert.equal(c.estado.enviadas.length, 2);
  assert.equal(c.exec().retomar_em, '2026-12-13T12:00:00.000Z');
  c.ate('2026-12-13T12:03:00Z');
  assert.deepEqual(await c.tick(), ['m4']);
});

test('teste acelerado ignora a janela (dá para testar à noite)', async () => {
  const c = cenario({ modo: 'teste', testadores: [TEL], inicio: '2026-12-12T01:00:00Z' }); // 22h
  await c.msg('Olá');
  await c.msg('1');
  c.avancar(3 * MIN + 1);
  assert.deepEqual(await c.tick(), ['m4']);
});

test('ajustarJanela: dentro fica; antes das 9h vai para as 9h; a partir das 20h, 9h do dia seguinte', () => {
  const h = (iso) => new Date(bv.ajustarJanela(Date.parse(iso))).toISOString();
  assert.equal(h('2026-12-12T13:00:00.000Z'), '2026-12-12T13:00:00.000Z', '10h');
  assert.equal(h('2026-12-12T22:59:00.000Z'), '2026-12-12T22:59:00.000Z', '19h59');
  assert.equal(h('2026-12-12T23:00:00.000Z'), '2026-12-13T12:00:00.000Z', '20h → 9h do dia seguinte');
  assert.equal(h('2026-12-13T02:30:00.000Z'), '2026-12-13T12:00:00.000Z', '23h30 → 9h');
  assert.equal(h('2026-12-13T09:00:00.000Z'), '2026-12-13T12:00:00.000Z', '6h → 9h do mesmo dia');
});

// ─── 3d. Depois do fim ───────────────────────────────────────────────────

test('resposta depois do M5 abre o M8 — sem chamar ninguém e sem mais lembretes', async () => {
  const c = cenario();
  await ateOFim(c);
  const r = await c.msg('Oi, ainda tenho interesse');
  assert.equal(r.acao, 'm8');
  assert.equal(c.ultimo(), bv.montarM8('pt'));
  assert.equal(c.exec().status, 'aguardando_resposta', 'conversa reaberta');
  assert.equal(c.exec().concluida_em, null);
  assert.equal(c.estado.notificacoes.length, 0);
  await c.msg('1');
  assert.equal(c.ultimo(), bv.montarRespostaDuvida('pt', 'processo'));
  c.avancar(10 * 24 * HORA);
  const antes = c.estado.enviadas.length;
  await c.tick();
  assert.equal(c.estado.enviadas.length, antes, 'depois do M5 não há lembrete novo');
  assert.equal(c.exec().variaveis.motivo_fim, 'sem_resposta_final', 'fecha em silêncio e segue reabrível');
});

test('depois do fim: agradecimento fica sem resposta; atendente recebe o M6; tema vai direto à resposta', async () => {
  const c = cenario();
  await ateOFim(c);
  const r1 = await c.msg('Obrigado 🙏');
  assert.equal(r1.acao, 'cortesia_ignorada');
  const r2 = await c.msg('Vejo depois, mas quanto custa?');
  assert.equal(r2.acao, 'm8_resposta', 'só o toque exato em "Agora não" é tratado como agora não');
  assert.equal(c.ultimo(), bv.montarRespostaDuvida('pt', 'investimento'));

  const h = cenario();
  await ateOFim(h);
  await h.msg('Quero falar com uma pessoa');
  assert.equal(h.ultimo(), bv.montarM6('pt'));
});

test('abandonou a pergunta do perfil e voltou com a resposta: retoma de onde parou', async () => {
  const c = cenario();
  await c.msg('Olá');
  c.avancar(48 * HORA + MIN);
  await c.tick();
  assert.equal(c.exec().variaveis.motivo_fim, 'sem_resposta');
  c.avancar(3 * 24 * HORA);
  await c.msg('Sou atleta');
  assert.equal(c.ultimo(), bv.montarM3('pt', 'atleta'));
  assert.equal(c.exec().status, 'ativa');
});

test('conversa de antes de 18/12 (sem "proximo") segue: card → M4 com o link fixo; lembrete → M5', async () => {
  const c = cenario();
  await c.msg('Olá');
  const e = c.exec();
  // Como uma conversa do bot antigo ficou gravada.
  e.status = 'ativa';
  e.retomar_em = new Date(Date.parse(INICIO) - MIN).toISOString();
  e.variaveis = {
    programa: 'boas_vindas', idioma: 'pt', perfil: 'saber_mais', etapa: 'card_enviado',
    card_em: INICIO, link_url: 'https://bolsaatletausa.com/l/wabc123', link_slug: 'wabc123',
    vence_em: e.retomar_em, ultimo_envio_at: new Date(Date.parse(INICIO) - 24 * HORA).toISOString(),
  };
  assert.deepEqual(await c.tick(), ['m4']);
  const m4 = c.estado.enviadas.slice(-1)[0];
  assert.equal(m4.card.url, LINKS.pt, 'o link antigo por conversa não volta');
  assert.equal(c.exec().variaveis.proximo, 'm5');

  const l = cenario();
  await l.msg('Olá');
  const e2 = l.exec();
  e2.status = 'aguardando_resposta';
  e2.retomar_em = new Date(Date.parse(INICIO) - MIN).toISOString();
  e2.variaveis = {
    programa: 'boas_vindas', idioma: 'en', perfil: 'pai', etapa: 'lembrete_24h',
    vence_em: e2.retomar_em, ultimo_envio_at: new Date(Date.parse(INICIO) - 72 * HORA).toISOString(),
  };
  assert.deepEqual(await l.tick(), ['m5']);
  assert.equal(l.ultimo(), bv.montarM5('en'));
});

// ─── 4. Funções puras e textos ───────────────────────────────────────────

test('interpretarResposta aceita número, emoji, "opção N", toque e palavra', () => {
  assert.equal(bv.interpretarResposta('perfil', '2'), 'atleta');
  assert.equal(bv.interpretarResposta('perfil', '2.'), 'atleta');
  assert.equal(bv.interpretarResposta('perfil', '2️⃣'), 'atleta');
  assert.equal(bv.interpretarResposta('perfil', 'opção 3'), 'coach');
  assert.equal(bv.interpretarResposta('perfil', '4'), 'duvida');
  assert.equal(bv.interpretarResposta('perfil', 'Sou mãe de um atleta'), 'pai', 'mãe vence atleta');
  assert.equal(bv.interpretarResposta('perfil', 'Sou técnico, tenho atletas'), 'coach', 'técnico vence atleta');
  assert.equal(bv.interpretarResposta('perfil', 'I represent a school'), 'coach');
  assert.equal(bv.interpretarResposta('perfil', 'I am an athlete'), 'atleta');
  assert.equal(bv.interpretarResposta('perfil', 'tenho uma pergunta'), 'duvida');
  assert.notEqual(bv.interpretarResposta('perfil', 'Meu filho joga no clube da escola'), 'coach', 'escola/clube não fazem um coach');
  assert.equal(bv.interpretarResposta('perfil', '5'), null, 'fora do intervalo');
  assert.equal(bv.interpretarResposta('perfil', '12'), null, 'número de 2 dígitos não é opção');
  assert.equal(bv.interpretarResposta('idioma', '🇺🇸'), 'en');
  assert.equal(bv.interpretarResposta('idioma', 'Español'), 'es');
  assert.equal(bv.interpretarResposta('idioma', 'estoy interesado en la beca'), null, '"en" solto não escolhe inglês');
  assert.equal(bv.interpretarResposta('lembrete', 'agora não'), 'agora_nao');
  assert.equal(bv.interpretarResposta('lembrete', 'not now'), 'agora_nao');
  assert.equal(bv.interpretarResposta('duvidas', '8'), 'outra');
  assert.equal(bv.interpretarResposta('duvidas', 'quanto custa?'), 'investimento');
  assert.equal(bv.interpretarResposta('duvidas', 'what is the ideal age'), 'idade');
  assert.equal(bv.interpretarResposta('duvidas', '¿Cómo funcionan las becas?'), 'bolsas');
  assert.equal(bv.temaDaDuvida('Bolsa Atleta USA é confiável?'), null, 'o nome da marca não é "bolsas"');
});

test('SAIR: a palavra (com até 2 palavras junto) ou frase curta de descadastro', () => {
  assert.equal(bv.ehSair('Sair'), true);
  assert.equal(bv.ehSair(' STOP! '), true);
  assert.equal(bv.ehSair('salir'), true);
  assert.equal(bv.ehSair('Sair por favor'), true);
  assert.equal(bv.ehSair('stop it'), true);
  assert.equal(bv.ehSair('parar'), true);
  assert.equal(bv.ehSair('não quero receber'), true);
  assert.equal(bv.ehSair('meu filho vai sair do país'), false);
  assert.equal(bv.ehSair('quero saber mais'), false);
  assert.equal(bv.ehSair(''), false);
});

test('leitura de respostas comuns na pergunta do perfil', () => {
  const casos = [
    ['Meu filho é atleta', 'pai'],
    ['meu filho é goleiro do clube', 'pai'],
    ['é para o meu filho', 'pai'],
    ['my son is a player', 'pai'],
    ['mi hija juega al fútbol', 'pai'],
    ['2 filhos', 'pai'],
    ['Sou atleta, moro em outro país', 'atleta'],
    ['2 Sou atleta', 'atleta'],
    ['1 Sou pai, mãe ou responsável', 'pai'],
    ['Sou agente de atletas', 'coach'],
    ["I'm a player agent", 'coach'],
    ['Sou empresário de jogadores', 'coach'],
  ];
  for (const [texto, esperado] of casos) {
    assert.equal(bv.interpretarResposta('perfil', texto), esperado, `"${texto}"`);
  }
  assert.equal(bv.ehPedidoHumano('Sou agente de atletas'), false, 'se apresenta, não pede atendente');
  assert.equal(bv.ehPedidoHumano('quero falar com um agente'), true);
  assert.equal(bv.numeroPuro('2'), 2);
  assert.equal(bv.numeroPuro('2 filhos'), null);
});

test('dúvidas: "bolsa" no singular é o tema bolsas; o nome da marca não', () => {
  assert.equal(bv.temaDaDuvida('bolsa'), 'bolsas');
  assert.equal(bv.temaDaDuvida('Como funciona a bolsa?'), 'bolsas');
  assert.equal(bv.temaDaDuvida('quero saber da bolsa'), 'bolsas');
  assert.equal(bv.temaDaDuvida('Bolsa Atleta USA é confiável?'), null);
  assert.equal(bv.interpretarResposta('duvidas', 'bolsa'), 'bolsas');
});

test('SAIR só com palavra de pedido junto; "sair do Brasil?" não descadastra', () => {
  for (const t of ['Sair do Brasil?', 'Salir del país', 'sair de casa cedo', 'stop by tomorrow']) {
    assert.equal(bv.ehSair(t), false, `"${t}"`);
  }
  for (const t of ['sair', 'Sair por favor', 'STOP please', 'salir ya', 'stop it']) {
    assert.equal(bv.ehSair(t), true, `"${t}"`);
  }
});

test('agradecimento que puxa a frase não é dúvida', () => {
  assert.equal(bv.pareceDuvida('Obrigado, quando der eu preencho'), false);
  assert.equal(bv.pareceDuvida('Ok, vou ver com meu marido'), false);
  assert.equal(bv.pareceDuvida('Obrigado! Quanto custa?'), true, 'com "?" é dúvida');
  assert.equal(bv.pareceDuvida('Como funciona'), true);
});

test('cortesia: agradecimento curto ou só emoji; pergunta nunca', () => {
  for (const t of ['ok', 'Obrigado!', 'valeu', 'muito obrigada', 'thanks', 'gracias', '👍', '🙏🙏']) {
    assert.equal(bv.ehCortesia(t), true, `"${t}" é cortesia`);
  }
  for (const t of ['ok, mas quanto custa?', 'oi', 'tenho interesse', '1']) {
    assert.equal(bv.ehCortesia(t), false, `"${t}" não é cortesia`);
  }
});

test('idiomaDeEntrada: só o texto EXATO do link manda; sem link, só +55 completo é português', () => {
  assert.equal(bv.idiomaDeEntrada(T.entradas.instagram.es, TEL), 'es');
  assert.equal(bv.idiomaDeEntrada(`${T.entradas.site.en} My name is Ana.`, TEL), 'en', 'texto do link + algo no fim');
  assert.equal(bv.idiomaDeEntrada('Hi, I would like information', TEL), 'pt');
  assert.equal(bv.idiomaDeEntrada('Hi! Vi o anúncio de vocês', TEL), 'pt', 'palavra solta não é link');
  assert.equal(bv.idiomaDeEntrada('Hello, I saw your website', '351912345678'), null, 'de fora sem link: M1');
  assert.equal(bv.idiomaDeEntrada('Olá, quero saber mais', FORA), null);
  assert.equal(bv.ehNumeroBrasil('557188887777'), true, 'sem o 9º dígito');
  assert.equal(bv.ehNumeroBrasil('71988887777'), false, 'sem DDI não se presume Brasil');
  assert.equal(bv.ehNumeroBrasil('5521'), false);
});

test('textos: os 3 idiomas completos, a marca certa e o padrão do quadro', () => {
  const chaves = ['m2_direto', 'opcoes_perfil', 'lista_perfil', 'm3_pai', 'm3_atleta', 'm3_depois', 'm3_coach',
    'card_titulo', 'card_descricao', 'm8', 'opcoes_duvidas', 'lista_duvidas', 'lista_duvidas_rotulos', 'm8_respostas',
    'm8_depois', 'm4_antes', 'm4_depois', 'opcoes_m4', 'm5_antes', 'm5_depois', 'm6_antes', 'm6_depois', 'm7', 'm9',
    'm10', 'lista'];
  for (const idioma of ['pt', 'en', 'es']) {
    for (const k of chaves) assert.ok(T[idioma][k], `falta ${idioma}.${k}`);
    assert.equal(T[idioma].opcoes_perfil.length, bv.PERFIS.length);
    assert.equal(T[idioma].lista_perfil.length, bv.PERFIS.length);
    assert.equal(T[idioma].opcoes_duvidas.length, bv.DUVIDAS.length);
    assert.equal(T[idioma].lista_duvidas.length, bv.DUVIDAS.length);
    assert.equal(T[idioma].m8_respostas.length, bv.DUVIDAS.length);
  }
  const tudo = (idioma) => JSON.stringify(T[idioma]);
  assert.doesNotMatch(tudo('en'), /Bolsa Atleta USA/, 'inglês usa BAU Global');
  assert.doesNotMatch(tudo('es'), /Bolsa Atleta USA/, 'espanhol usa BAU Global');
  assert.doesNotMatch(tudo('pt'), /BAU Global/, 'português usa Bolsa Atleta USA');
  assert.match(T.pt.m3_pai, /\*Avaliação Estratégica\*/, 'negrito do WhatsApp é *asterisco simples*');
  const mensagens = JSON.stringify({ m1: T.m1, pt: T.pt, en: T.en, es: T.es });
  assert.doesNotMatch(mensagens, /\*\*/, 'markdown de quadro (**) não pode vazar para o WhatsApp');
  assert.doesNotMatch(mensagens, /—/, 'padrão do quadro: sem travessão');
  assert.doesNotMatch(mensagens, /\bOi!/, 'padrão do quadro: nunca "Oi!"');
  assert.doesNotMatch(mensagens, /2 minutos|2 minutes/, 'a avaliação leva cerca de 5 minutos');
});

test('detectarIdioma e detectarOrigem pelas mensagens prontas dos links', () => {
  for (const [origem, porIdioma] of Object.entries(T.entradas)) {
    for (const [idioma, texto] of Object.entries(porIdioma)) {
      assert.equal(bv.detectarIdioma(texto), idioma, `idioma de "${texto}"`);
      assert.equal(bv.detectarOrigem(texto), origem, `origem de "${texto}"`);
    }
  }
  assert.equal(bv.detectarIdioma('👋'), null);
});

// ─── 5. Integração ───────────────────────────────────────────────────────

test('motor: o bot roda antes do genérico e o genérico não toca nas conversas do bot', () => {
  const fonte = lerFonte(ENGINE_FILE);
  const entrada = fonte.slice(fonte.indexOf('const processarEvento'), fonte.indexOf('const processarResposta'));
  const idxBot = entrada.indexOf('tentarChatbot(evento)');
  assert.ok(idxBot > 0 && idxBot < entrada.indexOf('`fluxos?ativo=eq.true'), 'bot primeiro');
  assert.match(entrada, /if \(bot\.tratou\) return/, 'bot assumiu = nenhum fluxo genérico na mesma mensagem');

  const resposta = fonte.slice(fonte.indexOf('const processarResposta'), fonte.indexOf('const rodarTick'));
  assert.match(resposta, /!boasVindas\.ehExecucaoDoBot\(e\)/, 'resposta genérica ignora execução do bot');

  const tick = fonte.slice(fonte.indexOf('const rodarTick'), fonte.indexOf("functions.http('fluxoEngine'"));
  const idxRota = tick.indexOf('boasVindas.ehExecucaoDoBot(execucao)');
  const idxAbandono = tick.indexOf("status: 'abandonada'");
  assert.ok(idxRota > 0 && idxRota < idxAbandono, 'o tick entrega a execução ao bot ANTES do abandono genérico');

  const tentar = fonte.slice(fonte.indexOf('const tentarChatbot'), fonte.indexOf('// ─── ENTRADA'));
  assert.match(tentar, /catch \(e\)/, 'erro no bot não derruba o motor');
});

test('motor: fora de produção (SUPABASE_SCHEMA uat/dev) o bot não roda — o banco é o mesmo', () => {
  const fonte = lerFonte(ENGINE_FILE);
  assert.match(fonte, /const AMBIENTE_DE_TESTE = \['uat', 'dev'\]\.includes\(String\(process\.env\.SUPABASE_SCHEMA/);
  const tentar = fonte.slice(fonte.indexOf('const tentarChatbot'), fonte.indexOf('// ─── ENTRADA'));
  assert.match(tentar, /if \(!BOT_NESTE_AMBIENTE\) return \{ tratou: false \};/);
  const tick = fonte.slice(fonte.indexOf('const rodarTick'), fonte.indexOf("functions.http('fluxoEngine'"));
  const idxRota = tick.indexOf('boasVindas.ehExecucaoDoBot(execucao)');
  const idxPula = tick.indexOf('if (!BOT_NESTE_AMBIENTE) continue;');
  assert.ok(idxPula > idxRota && idxPula < tick.indexOf('chatbot().processarTick'), 'o tick de UAT não toca as conversas do bot');
  const uat = lerFonte(path.join(RAIZ, '.github', 'workflows', 'deploy-functions-uat.yml'));
  assert.match(uat, /SUPABASE_SCHEMA=uat/, 'o deploy de UAT precisa continuar gravando SUPABASE_SCHEMA=uat');
});

test('chatbot autônomo não responde quem está numa conversa aberta do bot de boas-vindas', () => {
  const fonte = lerFonte(AUTONOMO_FILE);
  assert.match(fonte, /variaveis->>programa=eq\.boas_vindas/);
  const bloco = fonte.slice(fonte.indexOf('const buscarConversasElegiveis'), fonte.indexOf('// ─── Transcript'));
  assert.match(bloco, /phonesNoChatbotBoasVindas/);
  assert.match(bloco, /for \(const c of livres\)/, 'só as conversas livres seguem');
  assert.match(bloco, /return \[\];\s*\}/, 'falha na checagem = ninguém responde neste tick');
});

test('cada mensagem ao contato passa pela checagem de lead (fora do teste)', () => {
  const fonte = lerFonte(BOT_FILE);
  const enviar = fonte.slice(fonte.indexOf('const enviar = async (ctx'), fonte.indexOf('const encerrar = async'));
  const idxLead = enviar.indexOf('repo.buscarLead');
  const idxEnvio = enviar.indexOf('envio.enviar');
  assert.ok(idxLead > 0 && idxLead < idxEnvio, 'checa "virou lead" ANTES de cada envio');
});

test('canal 100% automático: nenhuma conversa vira "handoff" nem chama a equipe', () => {
  const fonte = lerFonte(BOT_FILE);
  assert.doesNotMatch(fonte, /status: 'handoff'/, 'o bot não passa conversa para a equipe');
  assert.doesNotMatch(fonte, /criarLinkCurto|link_slug|slugDoLink/, 'nada de link curto por conversa');
  const avisos = fonte.match(/repo\.notificarEquipe\(/g) || [];
  assert.equal(avisos.length, 1, 'só o aviso interno de falha de sistema');
  const parar = fonte.slice(fonte.indexOf('const pararAposEnvio'), fonte.indexOf('const processarTick'));
  assert.match(parar, /repo\.notificarEquipe\(/, 'o único aviso é o de "o bot parou por falha"');
  const corpo = fonte.slice(fonte.indexOf('function criarBot'), fonte.indexOf('function criarRepoSupabase'));
  assert.doesNotMatch(corpo, /telefone: ceoWhatsapp/, 'o bot não manda WhatsApp ao CEO');
});

// ─── 5b. Achados da revisão adversarial ──────────────────────────────────

test('tick com foto velha da conversa (outro motor já mandou o M4) NÃO manda o M5 colado', async () => {
  const c = cenario();
  await c.msg('Olá, quero saber mais');
  await c.msg('1');
  c.avancar(24 * HORA + MIN);
  const velha = { ...c.exec(), variaveis: { ...c.exec().variaveis } }; // o lote que o 2º motor leu
  await c.tick(); // 1º motor: M4
  const depoisDoM4 = c.estado.enviadas.length;
  const r = await c.bot.processarTick(velha); // 2º motor, com a linha velha
  assert.ok(['ocupada', 'ja_tratada'].includes(r), `tick velho deve desistir (veio ${r})`);
  assert.equal(c.estado.enviadas.length, depoisDoM4, 'nada de M5 logo depois do M4');
  assert.equal(c.exec().variaveis.etapa, 'lembrete_24h');
});

test('o CEO testa com o próprio número quando ele está na lista de teste', async () => {
  const c = cenario({ modo: 'teste', testadores: [CEO] });
  const r = await c.msg('Oi', CEO);
  assert.equal(r.tratou, true);
  assert.equal(c.estado.enviadas.filter((m) => m.telefone === CEO).length, 1, 'o bot respondeu o CEO-testador');
});

test('lista de teste não vale no modo global (número de teste segue as regras normais)', async () => {
  const c = cenario({ modo: 'global', testadores: ['5571977776666'], leads: ['5571977776666'] });
  const r = await c.msg('Oi', '5571977776666');
  assert.equal(r.tratou, false);
  assert.equal(r.motivo, 'ja_e_lead');
});

test('figurinha/reação não conta como resposta', async () => {
  const c = cenario();
  await c.msg('Olá, quero saber mais');
  c.avancar(MIN);
  const antes = c.estado.enviadas.length;
  const r1 = await c.msg('', TEL, 'sticker');
  assert.equal(r1.acao, 'sem_texto_ignorada');
  assert.equal(c.estado.enviadas.length, antes, 'figurinha não gera M9');
  assert.equal(c.exec().variaveis.invalidas, 0);
});

test('figurinha sozinha não abre conversa com o bot', async () => {
  const c = cenario();
  const r = await c.msg('', TEL, 'sticker');
  assert.equal(r.tratou, false);
  assert.equal(c.estado.execucoes.length, 0);
});

test('SAIR com a Z-API fora: o descadastro vale mesmo sem o M10 sair', async () => {
  const c = cenario();
  await c.msg('Olá, quero saber mais');
  c.avancar(MIN);
  c.estado.envioFalha = true;
  await c.msg('SAIR');
  const contato = c.estado.contatos.get(TEL);
  assert.ok(contato.optout_at, 'opt-out gravado');
  assert.equal(c.exec().variaveis.motivo_fim, 'sair');
  assert.equal(c.exec().status, 'concluida');
});

test('descadastrado por outro caminho no meio da conversa: o lembrete não sai', async () => {
  const c = cenario();
  await c.msg('Olá, quero saber mais');
  await c.msg('1');
  const antes = c.estado.enviadas.length;
  c.estado.contatos.get(TEL).optout_at = new Date().toISOString();
  c.avancar(24 * HORA + MIN);
  await c.tick();
  assert.equal(c.estado.enviadas.length, antes);
  assert.equal(c.exec().variaveis.motivo_fim, 'optout');
});

test('virou lead e escreveu "ok": a conversa fecha na hora (sem esperar o lembrete)', async () => {
  const c = cenario();
  await c.msg('Olá, quero saber mais');
  await c.msg('1');
  c.estado.leads.add(TEL.slice(-8));
  c.avancar(HORA);
  const antes = c.estado.enviadas.length;
  const r = await c.msg('ok, preenchi');
  assert.equal(r.acao, 'virou_lead');
  assert.equal(c.estado.enviadas.length, antes);
  assert.equal(c.exec().variaveis.motivo_fim, 'virou_lead');
});

test('erro passageiro no meio da conversa não mata a conversa', async () => {
  const c = cenario();
  await c.msg('👋', FORA); // número de fora sem link → M1
  assert.equal(c.exec().variaveis.etapa, 'idioma');
  c.avancar(MIN);
  c.estado.envioFalha = true;
  const r = await c.msg('1', FORA);
  assert.equal(r.acao, 'erro');
  assert.ok(['ativa', 'aguardando_resposta'].includes(c.exec().status), 'continua aberta');
  assert.equal(c.exec().lock_until, null, 'trava liberada');
  c.estado.envioFalha = false;
  c.avancar(MIN);
  const r2 = await c.msg('1', FORA);
  assert.equal(r2.acao, 'm2', 'a próxima mensagem segue de onde parou');
});

test('RPC de lead fora no meio da conversa: a mensagem não cai no motor genérico', async () => {
  const c = cenario();
  await c.msg('Olá, quero saber mais');
  c.avancar(MIN);
  c.estado.leadFalha = true;
  const r = await c.msg('1');
  assert.equal(r.tratou, true, 'bot ligado: o genérico não responde por cima');
});

test('mensagem em rajada enquanto a anterior é tratada: espera a trava e responde', async () => {
  const c = cenario();
  await c.msg('👋', FORA); // M1
  c.avancar(MIN);
  const e = c.exec();
  e.lock_until = new Date(Date.parse(INICIO) + 10 * HORA).toISOString(); // outra mensagem em curso
  c.estado.aoEsperar = () => { e.lock_until = null; }; // ...que termina enquanto o bot espera
  const r = await c.msg('2', FORA);
  assert.equal(r.acao, 'm2', 'a 2ª mensagem não se perdeu');
  assert.equal(c.exec().variaveis.idioma, 'en');
});

test('tick: falha de leitura adia e tenta de novo; depois de 6 vezes fecha como erro', async () => {
  const c = cenario();
  await c.msg('Olá, quero saber mais');
  await c.msg('1');
  c.avancar(24 * HORA + MIN);
  c.estado.leadFalha = true;
  const r = await c.tick();
  assert.deepEqual(r, ['adiado']);
  for (let i = 0; i < 5; i++) {
    c.avancar(31 * MIN);
    await c.tick();
  }
  assert.equal(c.exec().status, 'erro');
  assert.equal(c.exec().variaveis.motivo_fim, 'falha_no_envio');
});

test('bot desligado no tick só adia conversa vencida e sem trava', async () => {
  const c = cenario();
  await c.msg('Olá, quero saber mais');
  await c.msg('1');
  c.avancar(24 * HORA + MIN);
  c.estado.bot.ativo = false;
  assert.deepEqual(await c.tick(), ['bot_desligado']);
  assert.ok(Date.parse(c.exec().retomar_em) > Date.parse(c.exec().variaveis.vence_em), 'adiou');
});

test('mensagem já saiu e a gravação falhou: o bot para e avisa — nunca manda a mensagem seguinte errada', async () => {
  const c = cenario();
  await c.msg('Olá, quero saber mais');
  await c.msg('1');
  c.avancar(24 * HORA + MIN);
  const antes = c.estado.enviadas.length;
  // O M4 sai, mas o PATCH que grava a etapa "lembrete_24h" falha.
  c.estado.falharSalvarSe = (patch) => patch.status === 'aguardando_resposta';
  await c.tick();
  assert.equal(c.estado.enviadas.length, antes + 1, 'o M4 saiu uma vez');
  assert.equal(c.exec().status, 'erro');
  assert.equal(c.exec().variaveis.motivo_fim, 'falha_apos_envio');
  assert.ok(c.estado.notificacoes.some((n) => /parou/.test(n.titulo)), 'equipe avisada da falha de sistema');
  c.avancar(4 * 24 * HORA);
  await c.tick();
  assert.equal(c.estado.enviadas.length, antes + 1, 'nenhum M5 depois disso');
});

test('M6 saiu e a gravação falhou: o bot não volta a falar', async () => {
  const c = cenario();
  await c.msg('Olá, quero saber mais');
  c.avancar(MIN);
  c.estado.falharSalvarSe = (patch) => Boolean(patch.variaveis?.pediu_atendimento_em);
  await c.msg('quero falar com um atendente');
  assert.equal(c.exec().status, 'erro');
  const antes = c.estado.enviadas.length;
  c.avancar(3 * 24 * HORA);
  await c.tick();
  await c.msg('1');
  assert.equal(c.estado.enviadas.length, antes);
});

test('"agora não" com a tag falhando: M7 sai, conversa fecha, nada de M5 depois', async () => {
  const c = cenario();
  await c.msg('Olá, quero saber mais');
  await c.msg('1');
  c.avancar(24 * HORA + MIN);
  await c.tick(); // M4
  c.avancar(HORA);
  c.estado.tagFalha = true;
  const r = await c.msg('2');
  assert.equal(r.acao, 'm7');
  assert.equal(c.exec().variaveis.motivo_fim, 'agora_nao');
  const antes = c.estado.enviadas.length;
  c.avancar(4 * 24 * HORA);
  await c.tick();
  assert.equal(c.estado.enviadas.length, antes);
});

test('SAIR com o opt-out falhando: a conversa do bot fecha mesmo assim', async () => {
  const c = cenario();
  await c.msg('Olá, quero saber mais');
  await c.msg('1');
  c.avancar(MIN);
  c.estado.optoutFalha = true;
  await c.msg('sair');
  assert.equal(c.exec().variaveis.motivo_fim, 'sair');
  assert.equal(c.exec().variaveis.optout_pendente, true);
  const antes = c.estado.enviadas.length;
  c.avancar(2 * 24 * HORA);
  await c.tick();
  assert.equal(c.estado.enviadas.length, antes, 'nenhum lembrete para quem pediu para sair');
});

test('chatbot autônomo não atropela o bot: handoff antigo, quem pediu para sair, M6/coach e conversas que o bot retoma', () => {
  const fonte = lerFonte(AUTONOMO_FILE);
  const bloco = fonte.slice(fonte.indexOf('const phonesNoChatbotBoasVindas'), fonte.indexOf('// ─── Busca as conversas'));
  assert.match(bloco, /status\.eq\.handoff,concluida_em\.gte\./);
  assert.match(bloco, /variaveis->>motivo_fim\.eq\.sair/, 'quem disse SAIR ao bot');
  assert.match(bloco, /variaveis->>motivo_fim\.in\.\(coach,fora_das_opcoes\),concluida_em\.gte\.\$\{desdeHandoff\}/);
  assert.match(
    bloco,
    /variaveis->>motivo_fim\.in\.\(sem_resposta_final,agora_nao,sem_resposta\),concluida_em\.gte\.\$\{desdeRetomada\}/,
    'resposta tardia (até 30 dias) é do bot de boas-vindas',
  );
  assert.match(fonte, /JANELA_RETOMADA_BOAS_VINDAS_MS = 30 \* 24 \* 3600 \* 1000/);
  assert.doesNotMatch(bloco, /optout_at/, 'opt-out de outros fluxos não muda o autônomo');
  // Aberta/retomável só cala o autônomo se o bot vai mesmo responder.
  assert.match(bloco, /if \(!boasVindasAtende\(travas, phone\)\) continue;/, 'bot desligado: o autônomo segue');
  assert.match(bloco, /if \(await ehLeadParaBoasVindas\(phone\)\) continue;/, 'lead: o bot nunca responde');
  const travas = fonte.slice(fonte.indexOf('const lerTravasBoasVindas'), fonte.indexOf('const boasVindasAtende'));
  assert.match(travas, /fluxos\?gatilho=eq\.boas_vindas&deleted_at=is\.null/);
  assert.match(travas, /configuracoes_sistema\?chave=eq\.chatbot_boas_vindas/);
  assert.match(travas, /\['teste', 'global'\]\.includes\(cfg\?\.modo\) \? cfg\.modo : 'desligado'/, 'config ilegível = bot desligado');
});

// ─── 5c. Opções clicáveis (lista da Z-API) ───────────────────────────────
// Só o FORMATO muda: o texto segue numerado (se a lista não aparecer, a pessoa
// responde pelo número) e o toque chega como o rótulo curto da opção.

const ORDEM_OPCOES = {
  idioma: ['pt', 'en', 'es'],
  perfil: ['pai', 'atleta', 'coach', 'duvida'],
  duvidas: ['processo', 'escolas', 'escolha', 'bolsas', 'investimento', 'idade', 'adaptacao', 'outra'],
  lembrete: ['duvida', 'agora_nao'],
};

test('opções clicáveis nascem desligadas: sem a chave, nenhuma mensagem leva lista', async () => {
  assert.equal(bv.normalizarConfig({ modo: 'global' }).opcoes_clicaveis, false);
  assert.equal(bv.normalizarConfig({ modo: 'global', opcoes_clicaveis: 'true' }).opcoes_clicaveis, false, 'só true de verdade liga');
  assert.equal(bv.normalizarConfig(null).opcoes_clicaveis, false);
  const c = cenario();
  await c.msg('👋', FORA);
  await c.msg('1', FORA);
  await c.msg('2', FORA);
  c.avancar(24 * HORA + MIN);
  await c.tick();
  assert.equal(c.estado.enviadas.length, 4, 'M1, M2, M3 e M4 numa mensagem só');
  assert.ok(c.estado.enviadas.every((m) => !m.opcoes), 'chave desligada = nenhuma lista');
});

test('chave ligada: M1, M2, M8 e M9 levam a lista certa e o texto continua numerado', async () => {
  const c = cenario({ clicaveis: true });
  await c.msg('👋', FORA);
  const m1 = c.estado.enviadas[0];
  assert.deepEqual(m1.opcoes, { titulo: T.lista_idioma.titulo, botao: T.lista_idioma.botao, itens: T.opcoes_idioma });
  assert.match(m1.texto, /1 🇧🇷 Português\n2 🇺🇸 English\n3 🇪🇸 Español$/, 'o número continua valendo');

  await c.msg('🇺🇸 English', FORA); // toque na lista = título da opção
  const m2 = c.estado.enviadas[1];
  assert.equal(c.exec().variaveis.idioma, 'en');
  assert.deepEqual(m2.opcoes, { titulo: T.en.lista.titulo, botao: T.en.lista.botao, itens: T.en.lista_perfil });
  assert.match(
    m2.texto,
    /1 I'm a parent or guardian\n2 I'm an athlete\n3 I'm a coach or represent a school or club\n4 I have a question$/,
  );

  c.avancar(20_000);
  await c.msg('hmm', FORA);
  const m9 = c.estado.enviadas[2];
  assert.ok(m9.texto.startsWith(T.en.m9));
  assert.deepEqual(m9.opcoes?.itens, T.en.lista_perfil, 'a repergunta também é clicável');

  await c.msg('I have a question', FORA);
  const m8 = c.estado.enviadas[3];
  assert.deepEqual(m8.opcoes, { ...T.en.lista_duvidas_rotulos, itens: T.en.lista_duvidas });
  await c.msg('What is the investment?', FORA); // toque no rótulo curto
  const resposta = c.estado.enviadas[4];
  assert.equal(resposta.texto, bv.montarRespostaDuvida('en', 'investimento'));
  assert.ok(resposta.card, 'a resposta sai com o card');
  assert.equal(resposta.opcoes, null, 'mensagem com card nunca leva lista');
  const evs = c.estado.eventos.filter((e) => e.tipo === 'mensagem_enviada');
  assert.equal(evs.find((e) => e.detalhe.mensagem === 'M2').detalhe.formato, 'lista', 'métrica: saiu clicável');
  assert.equal(evs.find((e) => e.detalhe.mensagem === 'M8_5').detalhe.formato, undefined);
});

test('chave ligada: o lembrete sai em duas mensagens — card e pergunta com a lista', async () => {
  const c = cenario({ clicaveis: true });
  await c.msg('Olá');
  await c.msg('Pai, mãe ou responsável');
  assert.equal(c.exec().variaveis.perfil, 'pai');
  c.avancar(24 * HORA + MIN);
  assert.deepEqual(await c.tick(), ['m4']);
  const [card, pergunta] = c.estado.enviadas.slice(-2);
  assert.ok(card.card, 'o card do lembrete continua com prévia');
  assert.ok(card.texto.startsWith(T.pt.m4_antes) && card.texto.includes(card.card.url));
  assert.doesNotMatch(card.texto, /Tenho uma dúvida/, 'a pergunta não vai junto do card');
  assert.equal(pergunta.texto, `${T.pt.m4_depois}\n1 Tenho uma dúvida\n2 Agora não`);
  assert.deepEqual(pergunta.opcoes?.itens, T.pt.opcoes_m4);
  assert.equal(c.exec().variaveis.etapa, 'lembrete_24h');

  await c.msg('Agora não');
  assert.equal(c.ultimo(), T.pt.m7);
  assert.equal(c.exec().status, 'concluida');
});

test('chave ligada: a pergunta do lembrete falha depois do card — conversa segue, card nunca é reenviado', async () => {
  const c = cenario({ clicaveis: true });
  await c.msg('Olá');
  await c.msg('1');
  c.avancar(24 * HORA + MIN);
  c.estado.falharEnvioSe = (m) => !!m.opcoes; // o card sai, a lista não
  assert.deepEqual(await c.tick(), ['m4'], 'falha passageira na pergunta não encerra nem adia o lembrete');
  c.estado.falharEnvioSe = null;
  assert.equal(c.exec().variaveis.etapa, 'lembrete_24h');
  assert.equal(c.estado.enviadas.filter((m) => m.card && m.texto.startsWith(T.pt.m4_antes)).length, 1, 'um card só');
  assert.equal(c.estado.notificacoes.length, 0, 'ninguém é acordado por isso');
  c.avancar(72 * HORA + MIN);
  await c.tick();
  assert.equal(c.ultimo(), bv.montarM5('pt'), 'o M5 sai no prazo');
});

test('chave ligada: virou lead entre o card e a pergunta do lembrete — para na hora', async () => {
  const c = cenario({ clicaveis: true });
  await c.msg('Olá');
  await c.msg('1');
  c.avancar(24 * HORA + MIN);
  c.estado.falharEnvioSe = (m) => {
    if (m.card) c.estado.leads.add(TEL.slice(-8)); // preencheu logo depois do card
    return false;
  };
  assert.deepEqual(await c.tick(), ['virou_lead']);
  assert.equal(c.exec().variaveis.motivo_fim, 'virou_lead');
  assert.ok(
    !c.estado.enviadas.some((m) => m.texto.startsWith(T.pt.m4_depois)),
    'a pergunta do lembrete não sai para quem já é lead',
  );
});

const titulosDe = (pergunta) => {
  if (pergunta === 'idioma') return [T.opcoes_idioma];
  const listas = [];
  for (const idioma of ['pt', 'en', 'es']) {
    const t = T[idioma];
    if (pergunta === 'perfil') listas.push(t.opcoes_perfil, t.lista_perfil);
    if (pergunta === 'duvidas') listas.push(t.opcoes_duvidas, t.lista_duvidas);
    if (pergunta === 'lembrete') listas.push(t.opcoes_m4);
  }
  return listas;
};

test('toque na lista: o texto e o rótulo curto de cada opção, em cada idioma, são entendidos', () => {
  for (const pergunta of Object.keys(ORDEM_OPCOES)) {
    for (const titulos of titulosDe(pergunta)) {
      titulos.forEach((titulo, i) => {
        assert.equal(
          bv.interpretarResposta(pergunta, titulo),
          ORDEM_OPCOES[pergunta][i],
          `"${titulo}" (${pergunta}) precisa ser entendido como ${ORDEM_OPCOES[pergunta][i]}`,
        );
      });
    }
  }
});

test('toque numa lista ANTIGA (de outra etapa) nunca vira escolha errada', () => {
  // A única coincidência permitida: "dúvida" de uma lista vale como "dúvida"
  // na outra (M2 e M4 têm "Tenho uma dúvida"; o M8 tem "Tenho outra dúvida").
  for (const pergunta of Object.keys(ORDEM_OPCOES)) {
    for (const outra of Object.keys(ORDEM_OPCOES)) {
      if (outra === pergunta) continue;
      for (const titulo of titulosDe(outra).flat()) {
        const r = bv.interpretarResposta(pergunta, titulo);
        assert.ok(r === null || r === 'duvida', `"${titulo}" (${outra}) virou "${r}" em ${pergunta}`);
      }
    }
  }
  for (const pergunta of Object.keys(ORDEM_OPCOES)) {
    for (const titulo of titulosDe(pergunta).flat()) {
      assert.equal(bv.ehSair(titulo), false, `"${titulo}" não é SAIR`);
      assert.equal(bv.ehPedidoHumano(titulo), false, `"${titulo}" não é pedido de atendente`);
    }
  }
});

test('"Agora não" tocado de novo depois do M7: silêncio — nada de M6 nem alerta', async () => {
  const c = cenario({ clicaveis: true });
  await c.msg(T.entradas.site.en, FORA);
  await c.msg("I'm a parent or guardian", FORA);
  c.avancar(24 * HORA + MIN);
  await c.tick();
  await c.msg('Not now', FORA);
  assert.equal(c.ultimo(), T.en.m7);
  const enviadas = c.estado.enviadas.length;
  c.avancar(MIN);
  const r = await c.msg('Not now', FORA);
  assert.equal(r.acao, 'agora_nao_repetido');
  assert.equal(c.estado.enviadas.length, enviadas, 'nada sai');
  assert.equal(c.estado.notificacoes.length, 0, 'a equipe não é chamada');
});

test('"Agora não" tocado depois do último lembrete (M5): recebe o M7 e entra na nutrição', async () => {
  const c = cenario({ clicaveis: true });
  await ateOFim(c);
  const r = await c.msg('Agora não');
  assert.equal(r.acao, 'm7');
  assert.equal(c.ultimo(), T.pt.m7);
  assert.equal(c.exec().variaveis.motivo_fim, 'agora_nao', 'conta como "agora não" no funil');
  assert.deepEqual(c.estado.contatos.get(TEL).tags, ['nutricao']);
  assert.equal(c.estado.notificacoes.length, 0);
});

test('send-whatsapp antigo (sem formato na resposta): a métrica grava "desconhecido", nunca "lista"', async () => {
  const c = cenario({ clicaveis: true });
  c.estado.semFormato = true;
  await c.msg('Olá');
  const ev = c.estado.eventos.find((e) => e.tipo === 'mensagem_enviada' && e.detalhe.mensagem === 'M2');
  assert.equal(ev.detalhe.formato, 'desconhecido');
});

test('limites do WhatsApp na lista: botão até 20, título e opções até 24 caracteres', () => {
  const rotulos = [['M1', T.lista_idioma, T.opcoes_idioma]];
  for (const idioma of ['pt', 'en', 'es']) {
    const t = T[idioma];
    rotulos.push([`${idioma} perfil`, t.lista, t.lista_perfil]);
    rotulos.push([`${idioma} lembrete`, t.lista, t.opcoes_m4]);
    rotulos.push([`${idioma} dúvidas`, t.lista_duvidas_rotulos, t.lista_duvidas]);
  }
  for (const [onde, lista, opcoes] of rotulos) {
    assert.ok(lista?.botao && lista.botao.length <= 20, `${onde}: botão "${lista?.botao}" passa de 20`);
    assert.ok(lista?.titulo && lista.titulo.length <= 24, `${onde}: título "${lista?.titulo}" passa de 24`);
    assert.ok(opcoes.length <= 10, `${onde}: WhatsApp aceita até 10 opções`);
    for (const o of opcoes) assert.ok(o.length <= 24, `${onde}: opção "${o}" passa de 24`);
  }
  for (const etapa of ['idioma', 'perfil', 'duvidas', 'lembrete_24h']) {
    for (const idioma of ['pt', 'en', 'es']) {
      for (const o of bv.listaDaEtapa(etapa, idioma).itens) assert.ok(o.length <= 24, `${etapa}/${idioma}: "${o}"`);
    }
  }
});

test('Z-API recusou a lista e saiu texto: a métrica registra o formato texto', async () => {
  const c = cenario({ clicaveis: true });
  c.estado.listaRecusada = true;
  await c.msg('Olá');
  const ev = c.estado.eventos.find((e) => e.tipo === 'mensagem_enviada' && e.detalhe.mensagem === 'M2');
  assert.equal(ev.detalhe.formato, 'texto');
  await c.msg('2');
  assert.equal(c.exec().variaveis.perfil, 'atleta', 'a conversa segue normal pelo número');
});

test('motor: a lista vira optionList do send-whatsapp com ids 1..n', () => {
  const fonte = lerFonte(ENGINE_FILE);
  const bloco = fonte.slice(fonte.indexOf('const enviarWhatsappBot'), fonte.indexOf('let botBoasVindas'));
  assert.match(bloco, /corpo\.optionList = \{/);
  assert.match(bloco, /buttonLabel: opcoes\.botao/);
  assert.match(bloco, /id: String\(i \+ 1\), title: titulo/);
  assert.match(bloco, /\} else if \(opcoes\?\.itens\?\.length\)/, 'card e lista nunca na mesma mensagem');
});

// ─── 6. Engine (aba Automações → Chatbot) e links fixos ──────────────────

const CRM = path.join(RAIZ, 'apps', 'crm', 'src');

test('os textos do Engine são a MESMA cópia dos textos do motor', () => {
  const motor = lerFonte(path.join(RAIZ, 'functions', 'fluxo-engine', 'boas-vindas-textos.json'));
  const engine = lerFonte(path.join(CRM, 'lib', 'chatbot-boas-vindas-textos.json'));
  assert.equal(engine, motor, 'editou um texto? copie o JSON para apps/crm/src/lib/chatbot-boas-vindas-textos.json');
});

test('links fixos: a migration cria os 3 slugs no encurtador, sem sobrescrever, e eles não colidem com rotas', () => {
  const sql = lerFonte(MIGRATION_LINKS_FILE);
  assert.match(sql, /ON CONFLICT \(slug\) DO NOTHING/, 'nunca sobrescreve um link editado no Engine');
  assert.match(sql, /information_schema\.tables/, 'uat/dev incompletos: decide pela tabela');
  const slugs = Object.values(LINKS).map((u) => new URL(u).pathname.slice(1));
  assert.deepEqual(slugs, ['avaliacao', 'evaluation', 'evaluacion']);
  const destinos = {
    avaliacao: 'https://www.bolsaatletausa.com/forms?utm_source=whatsapp&utm_medium=chatbot&utm_campaign=boas_vindas&utm_content=pt',
    evaluation: 'https://www.bolsaatletausa.com/en/forms?utm_source=whatsapp&utm_medium=chatbot&utm_campaign=boas_vindas&utm_content=en',
    evaluacion: 'https://www.bolsaatletausa.com/es/forms?utm_source=whatsapp&utm_medium=chatbot&utm_campaign=boas_vindas&utm_content=es',
  };
  for (const slug of slugs) {
    assert.ok(sql.includes(`('${slug}',\n           '${destinos[slug]}'`), `${slug} → ${destinos[slug]}`);
  }
  const reservadosEngine = lerFonte(path.join(CRM, 'lib', 'actions', 'links-curtos.ts'));
  const bloco = reservadosEngine.slice(reservadosEngine.indexOf('const SLUGS_RESERVADOS'), reservadosEngine.indexOf(']);'));
  // A lista de rotas reservadas do site mora em src/config/routes.ts no site
  // multipage e no próprio middleware.ts no site anterior (o de produção até o
  // multipage subir). Vale a que existir — e as pastas reais de app/[locale].
  const web = path.join(RAIZ, 'apps', 'web');
  const fontesRotas = [path.join(web, 'src', 'config', 'routes.ts'), path.join(web, 'middleware.ts')]
    .filter((arquivo) => fs.existsSync(arquivo));
  assert.ok(fontesRotas.length > 0, 'lista de rotas reservadas do site não encontrada');
  const rotasSite = fontesRotas.map((arquivo) => fs.readFileSync(arquivo, 'utf8')).join('\n');
  const pastasSite = pastasDeRota(path.join(web, 'app', '[locale]'));
  for (const slug of slugs) {
    assert.ok(!bloco.includes(`"${slug}"`), `"${slug}" é reservado no Engine`);
    assert.ok(!rotasSite.includes(`"${slug}"`) && !rotasSite.includes(`'${slug}'`), `"${slug}" é rota do site`);
    assert.ok(!pastasSite.has(slug), `"${slug}" é página do site`);
  }
});

/** Segmentos de rota em app/[locale] (atravessa grupos como "(site)"). */
function pastasDeRota(dir) {
  const nomes = new Set();
  if (!fs.existsSync(dir)) return nomes;
  for (const entrada of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entrada.isDirectory()) continue;
    if (/^\(.*\)$/.test(entrada.name)) {
      for (const nome of pastasDeRota(path.join(dir, entrada.name))) nomes.add(nome);
    } else {
      nomes.add(entrada.name);
    }
  }
  return nomes;
}

test('painel: cliques vêm dos 3 links fixos', () => {
  const queries = lerFonte(path.join(CRM, 'lib', 'chatbot-boas-vindas-queries.ts'));
  assert.match(queries, /\.in\("slug", SLUGS_AVALIACAO\)/);
  const shared = lerFonte(path.join(CRM, 'lib', 'chatbot-boas-vindas-shared.ts'));
  assert.match(shared, /export const LINKS_AVALIACAO: Record<IdiomaChatbot, string> = T\.links_avaliacao;/);
});

test('action de ligar: só o CEO, e a ordem nunca deixa o bot "meio ligado"', () => {
  const fonte = lerFonte(path.join(CRM, 'lib', 'actions', 'chatbot-boas-vindas.ts'));
  assert.match(fonte, /if \(papel !== "ceo"\) return \{ success: false/, 'só o CEO liga/desliga');
  assert.match(
    fonte,
    /ligar \? \[gravarConfig, \(\) => marcarLinha\(true\)\] : \[\(\) => marcarLinha\(false\), gravarConfig\]/,
    'desligar derruba a linha primeiro; ligar grava a config primeiro',
  );
  assert.match(fonte, /config\.modo === "teste" && config\.testadores\.length === 0/, 'teste sem número é recusado');
});

test('/fluxos não lista nem conta o chatbot (ele é gerido na aba Chatbot)', () => {
  const fonte = lerFonte(path.join(CRM, 'lib', 'fluxos-queries.ts'));
  const lista = fonte.slice(fonte.indexOf('export async function fetchFluxos'), fonte.indexOf('export async function fetchFluxo('));
  assert.match(lista, /\.neq\("gatilho", GATILHO_CHATBOT\)/);
  const resumo = fonte.slice(fonte.indexOf('export async function fetchResumoGeral'));
  assert.match(resumo, /\.neq\("gatilho", GATILHO_CHATBOT\)/);
});

test('o painel lê as travas de forma fail-closed (erro nunca aparece como ligado)', () => {
  const shared = lerFonte(path.join(CRM, 'lib', 'chatbot-boas-vindas-shared.ts'));
  assert.match(shared, /return ativo \? config\.modo : "desligado";/, 'modo efetivo exige as duas travas');
  const queries = lerFonte(path.join(CRM, 'lib', 'chatbot-boas-vindas-queries.ts'));
  assert.match(queries, /return parsed\.success \? parsed\.data : CHATBOT_CONFIG_PADRAO;/);
});
