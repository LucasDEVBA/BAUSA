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
//   3. O roteiro validado pelo CEO (M1→M10): idioma, perfil, card, lembretes,
//      regras globais (humano, SAIR, fora das opções, 48h, equipe assumiu).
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

const bv = require(BOT_FILE);

const lerFonte = (arquivo) => {
  assert.ok(fs.existsSync(arquivo), `Arquivo não encontrado: ${arquivo}`);
  return fs.readFileSync(arquivo, 'utf8');
};

const MIN = 60_000;
const HORA = 60 * MIN;
const TEL = '5571988887777';
const CEO = '5571991461565';

// ─── Banco em memória + relógio controlado ───────────────────────────────
function cenario({ ativo = true, modo = 'global', testadores = [], leads = [], equipe30d = false, clicaveis = false } = {}) {
  let agora = Date.parse('2026-12-11T13:00:00Z');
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
    links: [],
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
    adicionarTag: async (contato, tag) => {
      if (estado.tagFalha) throw new Error('tag quebrou');
      contato.tags = [...new Set([...(contato.tags || []), tag])];
    },
    criarLinkCurto: async (link) => {
      estado.links.push(link);
      return true;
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
  return { estado, bot, msg, avancar, tick, exec, textos };
}

const T = bv.TEXTOS;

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

// ─── 3. Roteiro validado ─────────────────────────────────────────────────

test('caminho feliz PT: M2 → card → M4 → "agora não" → M7 + tag nutrição', async () => {
  const c = cenario();
  await c.msg('Olá! Vim pelo Instagram da Bolsa Atleta USA e quero saber mais.');
  assert.equal(c.exec().variaveis.idioma, 'pt');
  assert.equal(c.exec().variaveis.origem, 'instagram');
  assert.ok(c.textos()[0].startsWith('Bem-vindo à Bolsa Atleta USA'), 'M2 direto (sem M1) abre com as boas-vindas');
  assert.match(c.textos()[0], /1 Sou pai\/mãe\n2 Sou atleta\n3 Quero saber mais$/);

  await c.msg('1');
  const card = c.estado.enviadas[1];
  assert.ok(card.texto.startsWith('Perfeito.\n\nMuitas famílias'), 'M3 do pai/mãe');
  assert.ok(card.card, 'M3 sai com o card clicável');
  assert.equal(card.card.titulo, 'Iniciar Avaliação Estratégica');
  assert.ok(card.texto.includes(card.card.url), 'o link precisa estar no texto para o card ser clicável');
  assert.match(c.estado.links[0].destino, /^https:\/\/www\.bolsaatletausa\.com\/forms\?utm_source=whatsapp&utm_medium=chatbot&utm_campaign=boas_vindas&utm_content=pt_pai&utm_term=instagram$/);

  c.avancar(23 * HORA);
  await c.tick();
  assert.equal(c.estado.enviadas.length, 2, 'nada antes de 24h');
  c.avancar(HORA + MIN);
  await c.tick();
  assert.ok(c.textos()[2].startsWith('Olá! Aqui é da *Bolsa Atleta USA*.'), 'M4 depois de 24h');
  assert.match(c.textos()[2], /1 Tenho uma dúvida\n2 Agora não$/);

  await c.msg('2');
  assert.equal(c.textos()[3], T.pt.m7);
  assert.deepEqual(c.estado.contatos.get(TEL).tags, ['nutricao']);
  assert.equal(c.exec().status, 'concluida');
});

test('sem resposta ao M4: M5 três dias depois e fim', async () => {
  const c = cenario();
  await c.msg('Olá');
  await c.msg('2');
  c.avancar(24 * HORA + MIN);
  await c.tick();
  c.avancar(72 * HORA + MIN);
  await c.tick();
  const ultimo = c.textos().slice(-1)[0];
  assert.ok(ultimo.startsWith('Olá! Este é o nosso último lembrete'), 'M5');
  assert.equal(c.exec().variaveis.motivo_fim, 'sem_resposta_final');
  c.avancar(10 * 24 * HORA);
  assert.deepEqual(await c.tick(), [], 'depois do M5 não sai mais nada');
});

test('resposta depois do M5 vira atendimento humano (M6 + aviso à equipe)', async () => {
  const c = cenario();
  await c.msg('Olá');
  await c.msg('3');
  c.avancar(24 * HORA + MIN);
  await c.tick();
  c.avancar(72 * HORA + MIN);
  await c.tick();
  c.avancar(2 * HORA);
  await c.msg('Oi, ainda tenho interesse');
  assert.equal(c.textos().slice(-1)[0], T.pt.m6);
  assert.equal(c.exec().status, 'handoff');
  assert.equal(c.estado.notificacoes.length, 1, 'aviso no Engine');
  assert.ok(c.estado.enviadas.some((m) => m.telefone === CEO), 'aviso no WhatsApp do CEO');
});

test('idioma: "Hi" responde em inglês, "Hola" em espanhol, sem sinal pergunta (M1)', async () => {
  const en = cenario();
  await en.msg("Hi! I came from BAU Global's Instagram and would like to know more.");
  assert.ok(en.textos()[0].startsWith('Welcome to BAU Global'));
  await en.msg('2');
  assert.ok(en.textos()[1].startsWith('Great.'));
  assert.match(en.estado.links[0].destino, /\/en\/forms\?/);
  assert.equal(en.estado.enviadas[1].card.titulo, 'Start strategic assessment');

  const es = cenario();
  await es.msg('Hola, buenas tardes');
  assert.ok(es.textos()[0].startsWith('Bienvenido a BAU Global'));

  const nada = cenario();
  await nada.msg('👋');
  assert.equal(nada.textos()[0], bv.montarM1());
  await nada.msg('3');
  assert.ok(nada.textos()[1].startsWith('Bienvenido a BAU Global'), 'escolheu espanhol no M1');
  const pt = cenario();
  await pt.msg('?');
  await pt.msg('1');
  assert.ok(pt.textos()[1].startsWith('Perfeito.\n\nNosso trabalho'), 'PT depois do M1 abre com "Perfeito."');
});

test('fora das opções: 1ª vez M9 repetindo as opções, 2ª vez atendimento humano', async () => {
  const c = cenario();
  await c.msg('Olá');
  c.avancar(MIN);
  await c.msg('não sei');
  assert.ok(c.textos()[1].startsWith(T.pt.m9));
  assert.match(c.textos()[1], /1 Sou pai\/mãe/);
  c.avancar(MIN);
  await c.msg('hein');
  assert.equal(c.textos()[2], T.pt.m6);
  assert.equal(c.exec().status, 'handoff');
});

test('mensagem em rajada logo depois da pergunta não vira M9', async () => {
  const c = cenario();
  await c.msg('Olá');
  await c.msg('tudo bem?'); // mesma rajada, segundos depois
  assert.equal(c.estado.enviadas.length, 1);
});

test('pedir atendente em qualquer ponto → M6 + humano', async () => {
  const c = cenario();
  await c.msg('Olá');
  await c.msg('quero falar com alguém');
  assert.equal(c.textos()[1], T.pt.m6);
  assert.equal(c.exec().status, 'handoff');
});

test('SAIR / STOP / SALIR → M10 e nunca mais', async () => {
  const c = cenario();
  await c.msg('Hi there');
  await c.msg('STOP');
  assert.equal(c.textos()[1], T.en.m10);
  assert.ok(c.estado.contatos.get(TEL).optout_at, 'opt-out gravado');
  const r = await c.msg('hello again');
  assert.equal(r.tratou, false);
  assert.equal(c.estado.enviadas.length, 2, 'nada depois do SAIR');
});

test('48h sem responder a pergunta → abandono silencioso', async () => {
  const c = cenario();
  await c.msg('Olá');
  c.avancar(48 * HORA + MIN);
  await c.tick();
  assert.equal(c.exec().status, 'abandonada');
  assert.equal(c.estado.enviadas.length, 1, 'abandono não manda mensagem');
});

test('depois do card, "ok obrigado" fica sem resposta; dúvida vira humano', async () => {
  const c = cenario();
  await c.msg('Olá');
  await c.msg('2');
  c.avancar(MIN);
  await c.msg('ok, obrigado');
  assert.equal(c.estado.enviadas.length, 2);
  await c.msg('Quanto custa?');
  assert.equal(c.textos()[2], T.pt.m6);
});

test('a equipe respondeu por fora: o bot sai de cena sem mandar lembrete', async () => {
  const c = cenario();
  await c.msg('Olá');
  await c.msg('1');
  c.avancar(30 * MIN);
  c.estado.equipeDepoisDe = Date.parse(new Date(Date.parse('2026-12-11T13:00:00Z') + 30 * MIN).toISOString());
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
  assert.equal(c.textos().slice(-1)[0], bv.montarM1());
});

// ─── 4. Funções puras e textos ───────────────────────────────────────────

test('interpretarResposta aceita número, emoji, "opção N" e palavra', () => {
  assert.equal(bv.interpretarResposta('perfil', '2'), 'atleta');
  assert.equal(bv.interpretarResposta('perfil', '2.'), 'atleta');
  assert.equal(bv.interpretarResposta('perfil', '2️⃣'), 'atleta');
  assert.equal(bv.interpretarResposta('perfil', 'opção 3'), 'saber_mais');
  assert.equal(bv.interpretarResposta('perfil', 'Sou mãe de um atleta'), 'pai', 'mãe vence atleta');
  assert.equal(bv.interpretarResposta('perfil', 'I am an athlete'), 'atleta');
  assert.equal(bv.interpretarResposta('perfil', '4'), null, 'fora do intervalo');
  assert.equal(bv.interpretarResposta('perfil', '12'), null, 'número de 2 dígitos não é opção');
  assert.equal(bv.interpretarResposta('idioma', '🇺🇸'), 'en');
  assert.equal(bv.interpretarResposta('idioma', 'Español'), 'es');
  assert.equal(bv.interpretarResposta('idioma', 'estoy interesado en la beca'), null, '"en" solto não escolhe inglês');
  assert.equal(bv.interpretarResposta('lembrete', 'agora não'), 'agora_nao');
  assert.equal(bv.interpretarResposta('lembrete', 'not now'), 'agora_nao');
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

test('textos: os 3 idiomas completos e a marca certa em cada um', () => {
  const chaves = ['m2_direto', 'opcoes_perfil', 'm3_pai', 'm3_atleta', 'm3_saber_mais', 'card_titulo', 'card_descricao',
    'm4_antes', 'm4_depois', 'opcoes_m4', 'm5_antes', 'm5_depois', 'm6', 'm7', 'm9', 'm10'];
  for (const idioma of ['pt', 'en', 'es']) {
    for (const k of chaves) assert.ok(T[idioma][k], `falta ${idioma}.${k}`);
  }
  const tudo = (idioma) => JSON.stringify(T[idioma]);
  assert.doesNotMatch(tudo('en'), /Bolsa Atleta USA/, 'inglês usa BAU Global');
  assert.doesNotMatch(tudo('es'), /Bolsa Atleta USA/, 'espanhol usa BAU Global');
  assert.doesNotMatch(tudo('pt'), /BAU Global/, 'português usa Bolsa Atleta USA');
  assert.match(T.pt.m3_pai, /\*Avaliação Estratégica\*/, 'negrito do WhatsApp é *asterisco simples*');
  assert.doesNotMatch(JSON.stringify(T), /\*\*/, 'markdown de quadro (**) não pode vazar para o WhatsApp');
});

test('detectarIdioma e detectarOrigem pelas mensagens prontas dos links', () => {
  for (const [origem, porIdioma] of Object.entries(T.entradas)) {
    for (const [idioma, texto] of Object.entries(porIdioma)) {
      assert.equal(bv.detectarIdioma(texto), idioma, `idioma de "${texto}"`);
      assert.equal(bv.detectarOrigem(texto), origem, `origem de "${texto}"`);
    }
  }
  assert.equal(bv.detectarIdioma('👍'), null);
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

test('figurinha/reação não conta como resposta; áudio chama a equipe', async () => {
  const c = cenario();
  await c.msg('Olá, quero saber mais');
  c.avancar(MIN);
  const antes = c.estado.enviadas.length;
  const r1 = await c.msg('', TEL, 'sticker');
  assert.equal(r1.acao, 'sem_texto_ignorada');
  assert.equal(c.estado.enviadas.length, antes, 'figurinha não gera M9');
  assert.equal(c.exec().variaveis.invalidas, 0);
  const r2 = await c.msg('', TEL, 'audio');
  assert.equal(r2.acao, 'handoff');
  assert.equal(c.exec().status, 'handoff');
  assert.equal(c.estado.notificacoes.length, 1);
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
  await c.msg('👋'); // sem idioma claro → M1
  assert.equal(c.exec().variaveis.etapa, 'idioma');
  c.avancar(MIN);
  c.estado.envioFalha = true;
  const r = await c.msg('1');
  assert.equal(r.acao, 'erro');
  assert.ok(['ativa', 'aguardando_resposta'].includes(c.exec().status), 'continua aberta');
  assert.equal(c.exec().lock_until, null, 'trava liberada');
  c.estado.envioFalha = false;
  c.avancar(MIN);
  const r2 = await c.msg('1');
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
  await c.msg('👋'); // M1
  c.avancar(MIN);
  const e = c.exec();
  e.lock_until = new Date(Date.parse('2026-12-11T13:00:00Z') + 10 * HORA).toISOString(); // outra mensagem em curso
  c.estado.aoEsperar = () => { e.lock_until = null; }; // ...que termina enquanto o bot espera
  const r = await c.msg('2');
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
  assert.ok(c.estado.notificacoes.some((n) => /parou/.test(n.titulo)), 'equipe avisada');
  c.avancar(4 * 24 * HORA);
  await c.tick();
  assert.equal(c.estado.enviadas.length, antes + 1, 'nenhum M5 depois disso');
});

test('M6 saiu e a gravação do handoff falhou: o bot não volta a falar', async () => {
  const c = cenario();
  await c.msg('Olá, quero saber mais');
  c.avancar(MIN);
  c.estado.falharSalvarSe = (patch) => patch.status === 'handoff';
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

test('chatbot autônomo também não atropela handoff recente nem quem pediu para sair', () => {
  const fonte = lerFonte(AUTONOMO_FILE);
  const bloco = fonte.slice(fonte.indexOf('const phonesNoChatbotBoasVindas'), fonte.indexOf('// ─── Busca as conversas'));
  assert.match(bloco, /status\.eq\.handoff,concluida_em\.gte\./);
  assert.match(bloco, /variaveis->>motivo_fim\.eq\.sair/, 'quem disse SAIR ao bot');
  assert.doesNotMatch(bloco, /optout_at/, 'opt-out de outros fluxos não muda o autônomo');
});

// ─── 5c. Opções clicáveis (lista da Z-API) ───────────────────────────────
// Só o FORMATO muda: o texto segue numerado (se a lista não aparecer, a pessoa
// responde pelo número) e o toque chega como o título da opção.

const ORDEM_OPCOES = {
  idioma: ['pt', 'en', 'es'],
  perfil: ['pai', 'atleta', 'saber_mais'],
  lembrete: ['duvida', 'agora_nao'],
};

test('opções clicáveis nascem desligadas: sem a chave, nenhuma mensagem leva lista', async () => {
  assert.equal(bv.normalizarConfig({ modo: 'global' }).opcoes_clicaveis, false);
  assert.equal(bv.normalizarConfig({ modo: 'global', opcoes_clicaveis: 'true' }).opcoes_clicaveis, false, 'só true de verdade liga');
  assert.equal(bv.normalizarConfig(null).opcoes_clicaveis, false);
  const c = cenario();
  await c.msg('👋');
  await c.msg('1');
  await c.msg('2');
  c.avancar(24 * HORA + MIN);
  await c.tick();
  assert.equal(c.estado.enviadas.length, 4, 'M1, M2, M3 e M4 numa mensagem só');
  assert.ok(c.estado.enviadas.every((m) => !m.opcoes), 'chave desligada = nenhuma lista');
});

test('chave ligada: M1, M2 e M9 levam a lista certa e o texto continua numerado', async () => {
  const c = cenario({ clicaveis: true });
  await c.msg('👋');
  const m1 = c.estado.enviadas[0];
  assert.deepEqual(m1.opcoes, { titulo: T.lista_idioma.titulo, botao: T.lista_idioma.botao, itens: T.opcoes_idioma });
  assert.match(m1.texto, /1 🇧🇷 Português\n2 🇺🇸 English\n3 🇪🇸 Español$/, 'o número continua valendo');

  await c.msg('🇺🇸 English'); // toque na lista = título da opção
  const m2 = c.estado.enviadas[1];
  assert.equal(c.exec().variaveis.idioma, 'en');
  assert.deepEqual(m2.opcoes, { titulo: T.en.lista.titulo, botao: T.en.lista.botao, itens: T.en.opcoes_perfil });
  assert.match(m2.texto, /1 I am a parent\n2 I am an athlete\n3 Learn more$/);

  c.avancar(20_000);
  await c.msg('hmm');
  const m9 = c.estado.enviadas[2];
  assert.ok(m9.texto.startsWith(T.en.m9));
  assert.deepEqual(m9.opcoes?.itens, T.en.opcoes_perfil, 'a repergunta também é clicável');

  await c.msg('I am an athlete');
  assert.equal(c.exec().variaveis.perfil, 'atleta');
  const m3 = c.estado.enviadas[3];
  assert.ok(m3.card, 'M3 continua com o card');
  assert.equal(m3.opcoes, null, 'mensagem com card nunca leva lista');
  const evs = c.estado.eventos.filter((e) => e.tipo === 'mensagem_enviada');
  assert.equal(evs.find((e) => e.detalhe.mensagem === 'M2').detalhe.formato, 'lista', 'métrica: saiu clicável');
  assert.equal(evs.find((e) => e.detalhe.mensagem === 'M3').detalhe.formato, undefined);
});

test('chave ligada: o lembrete sai em duas mensagens — card e pergunta com a lista', async () => {
  const c = cenario({ clicaveis: true });
  await c.msg('Olá');
  await c.msg('Sou pai/mãe');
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
  assert.equal(c.textos().slice(-1)[0], T.pt.m7);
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
  assert.ok(c.textos().slice(-1)[0].startsWith('Olá! Este é o nosso último lembrete'), 'o M5 sai no prazo');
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

test('toque na lista: o título de cada opção, em cada idioma, é entendido pelo bot', () => {
  const casos = [['idioma', T.opcoes_idioma]];
  for (const idioma of ['pt', 'en', 'es']) {
    casos.push(['perfil', T[idioma].opcoes_perfil], ['lembrete', T[idioma].opcoes_m4]);
  }
  for (const [pergunta, titulos] of casos) {
    titulos.forEach((titulo, i) => {
      assert.equal(
        bv.interpretarResposta(pergunta, titulo),
        ORDEM_OPCOES[pergunta][i],
        `"${titulo}" (${pergunta}) precisa ser entendido como ${ORDEM_OPCOES[pergunta][i]}`,
      );
    });
  }
});

test('toque numa lista ANTIGA (de outra etapa) nunca vira escolha errada', () => {
  const titulos = { idioma: [...T.opcoes_idioma], perfil: [], lembrete: [] };
  for (const idioma of ['pt', 'en', 'es']) {
    titulos.perfil.push(...T[idioma].opcoes_perfil);
    titulos.lembrete.push(...T[idioma].opcoes_m4);
  }
  for (const pergunta of Object.keys(titulos)) {
    for (const [outra, lista] of Object.entries(titulos)) {
      if (outra === pergunta) continue;
      for (const titulo of lista) {
        assert.equal(bv.interpretarResposta(pergunta, titulo), null, `"${titulo}" (${outra}) não pode valer em ${pergunta}`);
      }
    }
  }
  for (const titulo of [...titulos.perfil, ...titulos.lembrete, ...titulos.idioma]) {
    assert.equal(bv.ehSair(titulo), false, `"${titulo}" não é SAIR`);
    assert.equal(bv.ehPedidoHumano(titulo), false, `"${titulo}" não é pedido de atendente`);
  }
});

test('"Agora não" tocado de novo depois do M7: silêncio — nada de M6 nem alerta', async () => {
  const c = cenario({ clicaveis: true });
  await c.msg('Hello, I would like information');
  await c.msg('I am a parent');
  c.avancar(24 * HORA + MIN);
  await c.tick();
  await c.msg('Not now');
  assert.equal(c.textos().slice(-1)[0], T.en.m7);
  const enviadas = c.estado.enviadas.length;
  c.avancar(MIN);
  const r = await c.msg('Not now');
  assert.equal(r.acao, 'agora_nao_repetido');
  assert.equal(c.estado.enviadas.length, enviadas, 'nada sai');
  assert.equal(c.estado.notificacoes.length, 0, 'a equipe não é chamada');
});

test('"Agora não" tocado depois do último lembrete (M5): recebe o M7 e entra na nutrição', async () => {
  const c = cenario({ clicaveis: true });
  await c.msg('Olá');
  await c.msg('2');
  c.avancar(24 * HORA + MIN);
  await c.tick();
  c.avancar(72 * HORA + MIN);
  await c.tick();
  assert.equal(c.exec().variaveis.motivo_fim, 'sem_resposta_final');
  c.avancar(HORA);
  const r = await c.msg('Agora não');
  assert.equal(r.acao, 'm7');
  assert.equal(c.textos().slice(-1)[0], T.pt.m7);
  assert.equal(c.exec().variaveis.motivo_fim, 'agora_nao', 'conta como "agora não" no funil');
  assert.deepEqual(c.estado.contatos.get(TEL).tags, ['nutricao']);
  assert.equal(c.estado.notificacoes.length, 0);
});

test('depois do fim, pergunta com "depois" no meio continua indo para a equipe', async () => {
  const c = cenario();
  await c.msg('Olá');
  await c.msg('2');
  c.avancar(24 * HORA + MIN);
  await c.tick();
  c.avancar(72 * HORA + MIN);
  await c.tick();
  c.avancar(HORA);
  const r = await c.msg('Vejo depois, mas quanto custa?');
  assert.equal(r.acao, 'handoff', 'só o toque exato em "Agora não" é tratado como agora não');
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
    rotulos.push([idioma, T[idioma].lista, [...T[idioma].opcoes_perfil, ...T[idioma].opcoes_m4]]);
  }
  for (const [onde, lista, opcoes] of rotulos) {
    assert.ok(lista?.botao && lista.botao.length <= 20, `${onde}: botão "${lista?.botao}" passa de 20`);
    assert.ok(lista?.titulo && lista.titulo.length <= 24, `${onde}: título "${lista?.titulo}" passa de 24`);
    for (const o of opcoes) assert.ok(o.length <= 24, `${onde}: opção "${o}" passa de 24`);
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

// ─── 6. Engine (aba Automações → Chatbot) ────────────────────────────────

const CRM = path.join(RAIZ, 'apps', 'crm', 'src');

test('os textos do Engine são a MESMA cópia dos textos do motor', () => {
  const motor = lerFonte(path.join(RAIZ, 'functions', 'fluxo-engine', 'boas-vindas-textos.json'));
  const engine = lerFonte(path.join(CRM, 'lib', 'chatbot-boas-vindas-textos.json'));
  assert.equal(engine, motor, 'editou um texto? copie o JSON para apps/crm/src/lib/chatbot-boas-vindas-textos.json');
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
