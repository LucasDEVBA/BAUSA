'use strict';

/**
 * Chatbot de boas-vindas do WhatsApp — o fluxo validado pelo CEO em 09/12/2026
 * (quadro "Fluxo WhatsApp — Boas-vindas"). Leva quem chega pelo WhatsApp até a
 * Avaliação Estratégica (formulário) e sai de cena assim que a pessoa vira lead.
 *
 * Roda DENTRO do fluxo-engine (mesma entrada do zapi-inbox, mesmo tick, mesmas
 * tabelas fluxo_*), mas com regras próprias — não é um fluxo de blocos:
 * idioma, regras globais (humano/SAIR/fora das opções) e "virou lead → para"
 * não cabem no motor genérico sem distorcê-lo.
 *
 * INVARIANTES (guard: tests/chatbot-boas-vindas-invariants.test.js):
 *   1. DUAS travas próprias, fail-closed: `fluxos.ativo` da linha do bot
 *      (nasce FALSE) E `configuracoes_sistema.chatbot_boas_vindas.modo`
 *      (`desligado` | `teste` | `global`). Erro ao ler qualquer uma = desligado.
 *      Em `teste` só os números da lista de teste conversam com o bot.
 *   2. Quem já é lead (preencheu o formulário, em QUALQUER status) ou família
 *      cadastrada NUNCA entra — e a checagem se repete antes de CADA mensagem:
 *      virou lead no meio do caminho, o bot para na hora, em silêncio.
 *   3. Quem falou com a equipe nos últimos 30 dias não entra.
 *   4. Uma execução por contato (dedupe_key fixo) — duas mensagens simultâneas
 *      não abrem dois bots. Resposta é tratada com CAS (lock_until).
 *   5. Identificador com cara de LID (≥14 dígitos) não entra: sem o telefone
 *      real não dá para conferir a regra 2.
 */

const crypto = require('crypto');

const TEXTOS = require('./boas-vindas-textos.json');

const PROGRAMA = 'boas_vindas';
const GATILHO_BOT = 'boas_vindas';
const CONFIG_CHAVE = 'chatbot_boas_vindas';
const DEDUPE_KEY = 'boas_vindas';
const IDIOMAS = ['pt', 'en', 'es'];
const PERFIS = ['pai', 'atleta', 'saber_mais'];

const ETAPA = Object.freeze({
  IDIOMA: 'idioma',
  PERFIL: 'perfil',
  CARD: 'card_enviado',
  LEMBRETE: 'lembrete_24h',
});
const ETAPAS_COM_PERGUNTA = new Set([ETAPA.IDIOMA, ETAPA.PERFIL, ETAPA.LEMBRETE]);
const STATUS_ABERTOS = new Set(['ativa', 'aguardando_resposta']);

const MIN = 60_000;
const HORA = 60 * MIN;
const DIA = 24 * HORA;

// Prazos validados no quadro: 48h sem responder uma pergunta = abandono;
// lembrete 24h depois do card; lembrete final 3 dias depois do lembrete.
const PRAZOS_MS = { resposta: 48 * HORA, lembrete1: 24 * HORA, lembrete2: 72 * HORA };
// Número de teste com "teste acelerado": o mesmo fluxo em minutos (o tick
// roda a cada 5 min, então na prática cada passo leva de 5 a 10 min).
const PRAZOS_TESTE_MS = { resposta: 10 * MIN, lembrete1: 3 * MIN, lembrete2: 6 * MIN };

const LOCK_MS = 2 * MIN;
// Mensagens em rajada ("Olá" + "tudo bem?") chegam antes da pessoa ler a
// pergunta — resposta inválida nesse intervalo é ignorada, não vira M9.
const RAJADA_MS = 15_000;
// Lembrete muito atrasado (bot ficou desligado, tick parado) não sai fora de
// hora: a conversa é encerrada em silêncio.
const ATRASO_MAX_MS = 12 * HORA;
const ADIAMENTO_BOT_DESLIGADO_MS = HORA;
const RETRY_ENVIO_MS = 30 * MIN;
const MAX_TENTATIVAS_ENVIO = 6;
const JANELA_EQUIPE_DIAS = 30;
// Mensagem NOSSA que não foi o bot (equipe respondeu no celular): o espelho
// da própria mensagem do bot chega em segundos — passado esse respiro, todo
// from_me novo é gente da equipe, e o bot sai de cena.
const MARGEM_ESPELHO_MS = 2 * MIN;
const JANELA_RESPOSTA_TARDIA_MS = 30 * DIA;
const MAX_INVALIDAS = 2;
const TELEFONE_MIN = 10;
const TELEFONE_MAX = 13; // ≥14 dígitos = provável LID do WhatsApp novo
const CACHE_TTL_MS = 60_000;

const SITE = 'https://www.bolsaatletausa.com';
const LINK_CURTO_BASE = 'https://bolsaatletausa.com/l/';
const CARD_IMAGEM = `${SITE}/og-logo.jpg`;
const ENGINE_URL_PADRAO = 'https://bolsa-atleta-crm.vercel.app';
const ROTULO_IDIOMA = { pt: 'Português', en: 'Inglês', es: 'Espanhol' };

// ─── Texto: normalização e casamento de frases ───────────────────
const KEYCAP = /([1-9])️?⃣/g;

const semAcento = (s) =>
  String(s || '')
    .replace(KEYCAP, '$1')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');

/** Só letras/dígitos separados por 1 espaço — base de todo casamento de frase. */
const palavras = (s) => semAcento(s).replace(/[^a-z0-9#]+/g, ' ').trim();

const contemFrase = (texto, frase) => {
  const alvo = palavras(frase);
  if (!alvo) return false;
  return ` ${palavras(texto)} `.includes(` ${alvo} `);
};

const digitos = (v) => String(v || '').replace(/\D/g, '');

// ─── Interpretação das respostas ─────────────────────────────────
const OPCOES_ORDEM = {
  idioma: ['pt', 'en', 'es'],
  perfil: ['pai', 'atleta', 'saber_mais'],
  lembrete: ['duvida', 'agora_nao'],
};

// Ordem importa: "sou pai de um atleta" é pai (quem é atleta não diz "pai").
const ALIASES = {
  // Sem siglas de 2 letras: "en"/"es" são palavras comuns em espanhol.
  idioma: {
    pt: ['portugues', 'portuguese', 'brasil', 'brazil'],
    en: ['english', 'ingles'],
    es: ['espanol', 'spanish', 'espanhol', 'castellano'],
  },
  perfil: {
    pai: ['pai', 'mae', 'pais', 'responsavel', 'parent', 'father', 'mother', 'dad', 'mom', 'padre', 'madre', 'papa', 'mama'],
    atleta: ['atleta', 'athlete', 'jogador', 'jogadora', 'player', 'jugador', 'jugadora'],
    saber_mais: ['saber mais', 'quero saber', 'learn more', 'saber mas', 'quiero saber', 'mais informacoes', 'more information', 'mas informacion'],
  },
  lembrete: {
    duvida: ['duvida', 'pergunta', 'question', 'duda'],
    agora_nao: ['agora nao', 'nao agora', 'not now', 'ahora no', 'depois', 'mais tarde', 'later', 'despues'],
  },
};

const BANDEIRAS = [
  ['pt', ['🇧🇷', '🇵🇹']],
  ['en', ['🇺🇸', '🇬🇧']],
  ['es', ['🇪🇸', '🇲🇽', '🇦🇷', '🇨🇴', '🇨🇱', '🇵🇪', '🇺🇾', '🇵🇾']],
];

/** Número escolhido ("2", "2.", "2)", "2️⃣", "opção 2") — null se não começar por um. */
const numeroEscolhido = (texto) => {
  const t = semAcento(texto).trim();
  const m = t.match(/^(?:op(?:cao|tion|cion)\s*)?([1-9])(?![0-9])/);
  return m ? Number(m[1]) : null;
};

/** Devolve a chave da opção (ex.: 'pt', 'pai', 'agora_nao') ou null (fora das opções). */
const interpretarResposta = (pergunta, texto) => {
  const ordem = OPCOES_ORDEM[pergunta];
  if (!ordem) return null;
  const n = numeroEscolhido(texto);
  if (n !== null) return n <= ordem.length ? ordem[n - 1] : null;
  if (pergunta === 'idioma') {
    const bruto = String(texto || '');
    for (const [idioma, flags] of BANDEIRAS) if (flags.some((f) => bruto.includes(f))) return idioma;
  }
  for (const chave of ordem) {
    if (ALIASES[pergunta][chave].some((a) => contemFrase(texto, a))) return chave;
  }
  return null;
};

const PALAVRAS_SAIR = new Set(['sair', 'stop', 'salir']);
const FRASES_SAIR = new Set([
  'quero sair', 'pare', 'parar', 'para de mandar', 'pare de mandar', 'nao quero receber', 'nao quero mais',
  'descadastrar', 'remover', 'cancelar', 'unsubscribe', 'please stop', 'stop please',
  'no quiero recibir', 'dejar de recibir', 'no quiero mas', 'cancelar suscripcion',
]);
/** Pedido de descadastro: a palavra sozinha, ela + até 2 palavras ("sair por favor") ou uma frase curta conhecida. */
const ehSair = (texto) => {
  const p = palavras(texto);
  if (!p) return false;
  const lista = p.split(' ');
  if (PALAVRAS_SAIR.has(lista[0]) && lista.length <= 3) return true;
  return FRASES_SAIR.has(p);
};

const FRASES_HUMANO = [
  'atendente', 'humano', 'falar com alguem', 'falar com uma pessoa', 'falar com pessoa',
  'pessoa real', 'quero falar com', 'falar com voces',
  'human', 'real person', 'talk to someone', 'talk to a person', 'speak to someone',
  'speak with someone', 'agent', 'representative',
  'hablar con alguien', 'hablar con una persona', 'persona real', 'quiero hablar con', 'asesor', 'agente',
];
const ehPedidoHumano = (texto) => FRASES_HUMANO.some((f) => contemFrase(texto, f));

const PALAVRAS_DUVIDA = [
  'quanto', 'quanta', 'como', 'qual', 'quais', 'onde', 'quando', 'porque', 'por que', 'pq',
  'duvida', 'pergunta', 'preco', 'valor', 'custa', 'custo',
  'what', 'how', 'which', 'where', 'when', 'why', 'price', 'cost', 'question',
  'cuanto', 'cuanta', 'cual', 'donde', 'cuando', 'precio', 'costo', 'duda',
];
/** Depois do card, só dúvida de verdade chama humano — "ok, obrigado" fica sem resposta. */
const pareceDuvida = (texto) =>
  /[?¿]/.test(String(texto || '')) ||
  PALAVRAS_DUVIDA.some((p) => contemFrase(texto, p)) ||
  ehPedidoHumano(texto);

const ehReiniciarTeste = (texto) => palavras(texto) === '#reiniciar';

/** O texto é exatamente o "Agora não" da lista do lembrete (toque, em qualquer idioma). */
const ehToqueAgoraNao = (texto) => {
  const alvo = palavras(texto);
  return Boolean(alvo) && IDIOMAS.some((i) => palavras(TEXTOS[i].opcoes_m4[1]) === alvo);
};

// ─── Idioma e origem da primeira mensagem ────────────────────────
const MARCAS_IDIOMA = {
  pt: ['ola', 'oi', 'bom dia', 'boa tarde', 'boa noite', 'tudo bem', 'quero', 'gostaria', 'informacao',
    'informacoes', 'obrigado', 'obrigada', 'meu filho', 'minha filha', 'voce', 'vim pelo', 'saber mais', 'bolsa'],
  en: ['hi', 'hello', 'hey', 'good morning', 'good afternoon', 'good evening', 'would like', 'i would',
    'information', 'thanks', 'thank you', 'scholarship', 'my son', 'my daughter', 'interested', 'i came',
    'know more', 'i saw'],
  es: ['hola', 'buenos dias', 'buenas tardes', 'buenas noches', 'buenas', 'quiero', 'quisiera', 'informacion',
    'gracias', 'beca', 'mi hijo', 'mi hija', 'interesado', 'interesada', 'me gustaria', 'vengo', 'saber mas',
    'vi el anuncio'],
};

/** Idioma provável da mensagem; null quando não há sinal claro (aí o bot pergunta, M1). */
const detectarIdioma = (texto) => {
  const pontos = IDIOMAS.map((idioma) => ({
    idioma,
    n: MARCAS_IDIOMA[idioma].filter((m) => contemFrase(texto, m)).length,
  })).sort((a, b) => b.n - a.n);
  if (pontos[0].n === 0 || pontos[0].n === pontos[1].n) return null;
  return pontos[0].idioma;
};

/** De onde a pessoa veio — vem da mensagem pronta de cada link wa.me (ver textos.entradas). */
const detectarOrigem = (texto) => {
  if (contemFrase(texto, 'instagram') || contemFrase(texto, 'insta')) return 'instagram';
  if (['anuncio', 'ad', 'advert', 'propaganda'].some((p) => contemFrase(texto, p))) return 'anuncio';
  if (['site', 'website', 'sitio', 'sitio web', 'pagina'].some((p) => contemFrase(texto, p))) return 'site';
  return 'espontaneo';
};

// ─── Montagem das mensagens ──────────────────────────────────────
const textosDo = (idioma) => TEXTOS[IDIOMAS.includes(idioma) ? idioma : 'pt'];

const listaOpcoes = (opcoes) => opcoes.map((o, i) => `${i + 1} ${o}`).join('\n');

const opcoesDaEtapa = (etapa, idioma) => {
  if (etapa === ETAPA.IDIOMA) return TEXTOS.opcoes_idioma;
  if (etapa === ETAPA.PERFIL) return textosDo(idioma).opcoes_perfil;
  if (etapa === ETAPA.LEMBRETE) return textosDo(idioma).opcoes_m4;
  return [];
};

const montarM1 = () => `${TEXTOS.m1}\n\n${listaOpcoes(TEXTOS.opcoes_idioma)}`;

const montarM2 = (idioma, aposM1) => {
  const t = textosDo(idioma);
  const corpo = aposM1 && t.m2_apos_m1 ? t.m2_apos_m1 : t.m2_direto;
  return `${corpo}\n\n${listaOpcoes(t.opcoes_perfil)}`;
};

// Z-API só monta o card clicável se o link estiver no texto da mensagem.
const montarM3 = (idioma, perfil, url) => `${textosDo(idioma)[`m3_${perfil}`]}\n\n${url}`;

const montarM4 = (idioma, url) => {
  const t = textosDo(idioma);
  return `${t.m4_antes}\n\n${url}\n\n${t.m4_depois}\n${listaOpcoes(t.opcoes_m4)}`;
};

// Com a lista ligada, o lembrete sai em duas mensagens: o card (o link
// continua com prévia) e a pergunta com a lista — a lista não leva card.
const montarM4Card = (idioma, url) => `${textosDo(idioma).m4_antes}\n\n${url}`;
const montarM4Pergunta = (idioma) => {
  const t = textosDo(idioma);
  return `${t.m4_depois}\n${listaOpcoes(t.opcoes_m4)}`;
};

const montarM5 = (idioma, url) => {
  const t = textosDo(idioma);
  return `${t.m5_antes}\n\n${url}\n\n${t.m5_depois}`;
};

const montarM9 = (etapa, idioma) => {
  const cabeca = etapa === ETAPA.IDIOMA ? TEXTOS.m9_idioma : textosDo(idioma).m9;
  return `${cabeca}\n\n${listaOpcoes(opcoesDaEtapa(etapa, idioma))}`;
};

// Lista de opções clicável (chave "Opções clicáveis" na aba Chatbot). Só muda
// o FORMATO: o texto segue com as opções numeradas, e o toque na lista chega
// como o título da opção — o mesmo texto que a pessoa poderia digitar.
const listaDaEtapa = (etapa, idioma) => {
  const itens = opcoesDaEtapa(etapa, idioma);
  if (!itens.length) return null;
  const rotulos = etapa === ETAPA.IDIOMA ? TEXTOS.lista_idioma : textosDo(idioma).lista;
  return { titulo: rotulos.titulo, botao: rotulos.botao, itens };
};

const montarCard = (idioma, url) => {
  const t = textosDo(idioma);
  return { url, titulo: t.card_titulo, descricao: t.card_descricao, imagem: CARD_IMAGEM };
};

const urlFormulario = (idioma, perfil, origem) => {
  const prefixo = idioma === 'en' ? '/en' : idioma === 'es' ? '/es' : '';
  const params = new URLSearchParams({
    utm_source: 'whatsapp',
    utm_medium: 'chatbot',
    utm_campaign: 'boas_vindas',
    utm_content: `${idioma}_${perfil}`,
    utm_term: origem || 'espontaneo',
  });
  return `${SITE}${prefixo}/forms?${params.toString()}`;
};

/** Slug determinístico por execução → um link curto por conversa = clique por pessoa. */
const slugDoLink = (execucaoId) =>
  `w${crypto.createHash('sha256').update(String(execucaoId)).digest('hex').slice(0, 10)}`;

// ─── Gate (as duas travas) ───────────────────────────────────────
const normalizarConfig = (bruto) => {
  const v = typeof bruto === 'string' ? JSON.parse(bruto) : bruto;
  if (!v || typeof v !== 'object') {
    return { modo: 'desligado', testadores: [], teste_acelerado: true, opcoes_clicaveis: false };
  }
  const modo = ['desligado', 'teste', 'global'].includes(v.modo) ? v.modo : 'desligado';
  const testadores = Array.isArray(v.testadores) ? v.testadores.map(digitos).filter((t) => t.length >= 8) : [];
  // Lista clicável nasce desligada: só `true` explícito liga.
  return { modo, testadores, teste_acelerado: v.teste_acelerado !== false, opcoes_clicaveis: v.opcoes_clicaveis === true };
};

// Número inteiro, sem o 9º dígito do celular BR (a Z-API às vezes o omite) e
// com DDI 55 quando vier só DDD+número. Casar só o final aceitaria estranhos.
const chaveTelefone = (telefone) => {
  let d = digitos(telefone);
  if (d.length === 10 || d.length === 11) d = `55${d}`;
  if (d.length === 13 && d.startsWith('55') && d[4] === '9') d = d.slice(0, 4) + d.slice(5);
  return d;
};

/** Número da lista de teste? Só vale no modo teste — no global todo mundo segue as regras normais. */
const ehTestador = (cfg, telefone) => {
  if (cfg?.modo !== 'teste') return false;
  const alvo = chaveTelefone(telefone);
  return alvo.length >= 10 && (cfg?.testadores || []).some((t) => chaveTelefone(t) === alvo);
};

/** true = o bot pode conversar com este número agora. Qualquer dúvida = não. */
const gateLiberado = (bot, cfg, teste) => {
  if (!bot || bot.ativo !== true) return false;
  if (cfg?.modo === 'global') return true;
  if (cfg?.modo === 'teste') return teste === true;
  return false;
};

const ehExecucaoDoBot = (execucao) => execucao?.variaveis?.programa === PROGRAMA;

// ════════════════════════════════════════════════════════════════
// Núcleo do bot. As dependências entram por parâmetro para o guard de CI
// conseguir rodar conversas inteiras com um banco em memória.
//   repo:   acesso a dados (ver criarRepoSupabase)
//   envio:  { enviar({ telefone, nome, texto, card }) → { enviado, motivo } }
// ════════════════════════════════════════════════════════════════
class VirouLead extends Error {
  constructor(formSubmissionId) {
    super('virou_lead');
    this.formSubmissionId = formSubmissionId || null;
  }
}

// Mídia sem legenda que pede gente (áudio, foto, vídeo, documento). Figurinha,
// reação e afins não são resposta — o bot ignora em silêncio.
const MIDIA_PARA_EQUIPE = new Set(['audio', 'image', 'video', 'document']);
// Outra mensagem da mesma pessoa está sendo tratada (trava): espera e tenta de
// novo, senão a 2ª mensagem de uma rajada ("Oi" + "sou pai") se perderia. Curto
// de propósito: o zapi-inbox espera no máximo 15 s pela resposta do motor.
const ESPERAS_OCUPADA_MS = [1500, 3000, 4500];
const ACOES_REPETIR = new Set(['ocupada', 'duplicada', 'erro_entrada']);

const temTexto = (texto) => String(texto || '').trim().length > 0;
const contatoSaiu = (contato) => contato?.optin === false || Boolean(contato?.optout_at);
const esperarPadrao = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function criarBot({
  repo, envio, registrarEvento, log = () => {}, agora = () => Date.now(), env = {}, esperar = esperarPadrao,
}) {
  const engineUrl = String(env.ENGINE_URL || ENGINE_URL_PADRAO).replace(/\/+$/, '');
  const ceoWhatsapp = digitos(env.CEO_WHATSAPP);
  const ceoChave = ceoWhatsapp ? chaveTelefone(ceoWhatsapp) : '';
  const iso = (ms = 0) => new Date(agora() + ms).toISOString();

  // A equipe respondeu a pessoa por fora do bot? (testador não conta: o
  // número de teste costuma ser o do CEO, que recebe os avisos do sistema).
  const equipeAssumiu = async (ctx) => {
    if (ctx.teste) return false;
    const ultimoEnvio = Date.parse(ctx.v.ultimo_envio_at || '');
    if (!ultimoEnvio) return false;
    return repo.equipeFalouDesde(ctx.telefone, new Date(ultimoEnvio + MARGEM_ESPELHO_MS).toISOString());
  };

  const prazo = (ctx, nome) =>
    (ctx.teste && ctx.cfg.teste_acelerado ? PRAZOS_TESTE_MS : PRAZOS_MS)[nome];

  const evento = (ctx, tipo, detalhe = {}) =>
    registrarEvento(ctx.exec.id, ctx.bot.id, null, tipo, { programa: PROGRAMA, ...detalhe });

  // Reabrindo uma conversa abandonada: o fim só some quando ela salva de novo
  // (se a retomada falhar no meio, a conversa continua reabrível).
  const salvar = (ctx, patch = {}) =>
    repo.salvarExecucao(ctx.exec.id, {
      variaveis: ctx.v,
      lock_until: null,
      ...(ctx.reabrindo ? { concluida_em: null } : {}),
      ...patch,
    });

  // Toda mensagem ao contato passa por aqui: a regra dura (virou lead → para)
  // é conferida ANTES de cada envio, não só na entrada.
  const enviar = async (ctx, rotulo, texto, card = null, lista = null) => {
    if (!ctx.teste) {
      const lead = await repo.buscarLead(ctx.telefone);
      if (lead) throw new VirouLead(lead.formSubmissionId);
    }
    const opcoes = lista && ctx.cfg?.opcoes_clicaveis === true ? lista : null;
    const r = await envio.enviar({ telefone: ctx.telefone, nome: ctx.contato?.nome || null, texto, card, opcoes });
    if (!r || r.enviado !== true) throw new Error(`envio_falhou:${r?.motivo || 'desconhecido'}`);
    ctx.v.ultimo_envio_at = iso();
    const detalhe = { mensagem: rotulo, idioma: ctx.v.idioma || null };
    // 'lista' = saiu clicável; 'texto' = a Z-API recusou e saiu numerado.
    if (opcoes) detalhe.formato = r.formato || 'desconhecido';
    await evento(ctx, 'mensagem_enviada', detalhe);
  };

  // Tag de nutrição é melhor esforço: a conversa já fechou, falhar aqui não a reabre.
  const marcarNutricao = async (ctx) => {
    try {
      await repo.adicionarTag(ctx.contato, 'nutricao');
    } catch (e) {
      log('WARN', 'chatbot_tag_falhou', { execucao: ctx.exec.id, error: e.message });
    }
  };

  const encerrar = async (ctx, status, motivo, tipoEvento, detalhe = {}) => {
    ctx.v.motivo_fim = motivo;
    await salvar(ctx, { status, retomar_em: null, concluida_em: iso() });
    await evento(ctx, tipoEvento, { motivo, ...detalhe });
  };

  const encerrarVirouLead = async (ctx, formSubmissionId) => {
    ctx.v.lead_em = iso();
    if (formSubmissionId) ctx.v.form_submission_id = formSubmissionId;
    await evento(ctx, 'lead_criado', { form_submission_id: formSubmissionId || null });
    await encerrar(ctx, 'concluida', 'virou_lead', 'concluiu');
  };

  // `vence_em` guarda o prazo ORIGINAL: o adiamento de "bot desligado" mexe
  // só em retomar_em, e o teste de atraso precisa do prazo de verdade.
  const aguardar = (ctx, etapa, ms) => {
    ctx.v.etapa = etapa;
    ctx.v.vence_em = iso(ms);
    return salvar(ctx, { status: 'aguardando_resposta', retomar_em: ctx.v.vence_em });
  };

  const avisarEquipe = async (ctx, motivo, ultimaMensagem) => {
    const nome = ctx.contato?.nome ? `${ctx.contato.nome} (+${ctx.telefone})` : `+${ctx.telefone}`;
    const idioma = ROTULO_IDIOMA[ctx.v.idioma] || 'idioma ainda não escolhido';
    const trecho = String(ultimaMensagem || '').replace(/\s+/g, ' ').trim().slice(0, 300) || '(sem texto)';
    const mensagem =
      `💬 *Contato pediu atendimento no WhatsApp*\n\n• ${nome} · ${idioma}\n• Última mensagem: “${trecho}”` +
      `\n\nResponder agora 👉 ${engineUrl}/whatsapp`;
    try {
      await repo.notificarEquipe({
        titulo: `Chatbot: ${nome} pediu atendimento`,
        mensagem: `Última mensagem: “${trecho}” (${idioma}). O bot parou de responder esse contato.`,
        link: '/whatsapp',
      });
    } catch (e) {
      log('WARN', 'chatbot_aviso_engine_falhou', { error: e.message });
    }
    if (ceoWhatsapp && ceoChave !== chaveTelefone(ctx.telefone)) {
      try {
        await envio.enviar({ telefone: ceoWhatsapp, nome: 'CEO', texto: mensagem, card: null });
      } catch (e) {
        log('WARN', 'chatbot_aviso_whatsapp_falhou', { error: e.message });
      }
    }
    log('INFO', 'chatbot_handoff', { execucao: ctx.exec.id, motivo });
  };

  const passarParaHumano = async (ctx, motivo, ultimaMensagem) => {
    await enviar(ctx, 'M6', textosDo(ctx.v.idioma).m6);
    ctx.v.handoff_em = iso();
    ctx.v.motivo_handoff = motivo;
    ctx.v.motivo_fim = 'handoff';
    await salvar(ctx, { status: 'handoff', retomar_em: null, concluida_em: iso() });
    await evento(ctx, 'handoff', { motivo });
    await avisarEquipe(ctx, motivo, ultimaMensagem);
  };

  // O descadastro vale mesmo que a confirmação (M10) não saia: grava ANTES.
  // Se nem o opt-out gravar, a conversa do bot fecha do mesmo jeito (nenhum
  // lembrete sai) e o pendente fica marcado para a equipe ver.
  const sair = async (ctx) => {
    try {
      await repo.marcarOptout(ctx.contato.id);
      ctx.v.optout_em = iso();
    } catch (e) {
      ctx.v.optout_pendente = true;
      log('ERROR', 'chatbot_optout_nao_gravou', { execucao: ctx.exec.id, error: e.message });
    }
    try {
      await enviar(ctx, 'M10', textosDo(ctx.v.idioma).m10);
    } catch (e) {
      if (e instanceof VirouLead) throw e;
      log('WARN', 'chatbot_m10_nao_saiu', { execucao: ctx.exec.id, error: e.message });
    }
    await encerrar(ctx, 'concluida', 'sair', 'concluiu');
  };

  const garantirLink = async (ctx) => {
    if (ctx.v.link_url) return ctx.v.link_url;
    const destino = urlFormulario(ctx.v.idioma, ctx.v.perfil, ctx.v.origem);
    const slug = slugDoLink(ctx.exec.id);
    let url = destino;
    try {
      const ok = await repo.criarLinkCurto({
        slug,
        destino,
        titulo: `Chatbot WhatsApp — ${ctx.v.idioma}/${ctx.v.perfil}`,
        utm_content: `${ctx.v.idioma}_${ctx.v.perfil}`,
        utm_term: ctx.v.origem || 'espontaneo',
      });
      if (ok) url = `${LINK_CURTO_BASE}${slug}`;
    } catch (e) {
      // Sem link curto o card sai com a URL longa — perde só a contagem de clique.
      log('WARN', 'chatbot_link_curto_falhou', { error: e.message });
    }
    ctx.v.link_slug = url === destino ? null : slug;
    ctx.v.link_url = url;
    return url;
  };

  const enviarCard = async (ctx) => {
    const url = await garantirLink(ctx);
    await enviar(ctx, 'M3', montarM3(ctx.v.idioma, ctx.v.perfil, url), montarCard(ctx.v.idioma, url));
    ctx.v.card_em = iso();
    ctx.v.etapa = ETAPA.CARD;
    ctx.v.vence_em = iso(prazo(ctx, 'lembrete1'));
    await salvar(ctx, { status: 'ativa', retomar_em: ctx.v.vence_em });
  };

  const respostaInvalida = async (ctx, texto) => {
    const ultimoEnvio = Date.parse(ctx.v.ultimo_envio_at || '') || 0;
    if (agora() - ultimoEnvio < RAJADA_MS) {
      await salvar(ctx); // só libera o lock
      return 'rajada_ignorada';
    }
    ctx.v.invalidas = (Number(ctx.v.invalidas) || 0) + 1;
    await evento(ctx, 'resposta_recebida', { etapa: ctx.v.etapa, valida: false, tentativa: ctx.v.invalidas });
    if (ctx.v.invalidas >= MAX_INVALIDAS) {
      await passarParaHumano(ctx, 'respostas_fora_das_opcoes', texto);
      return 'handoff';
    }
    await enviar(ctx, 'M9', montarM9(ctx.v.etapa, ctx.v.idioma), null, listaDaEtapa(ctx.v.etapa, ctx.v.idioma));
    await salvar(ctx, { status: 'aguardando_resposta' });
    return 'm9';
  };

  // Áudio/foto/vídeo/documento sem legenda: o bot não entende — chama a
  // equipe. Figurinha, reação e afins: não é resposta, fica em silêncio.
  const semTextoNaConversa = async (ctx, tipo) => {
    if (MIDIA_PARA_EQUIPE.has(tipo)) {
      await passarParaHumano(ctx, 'mandou_midia', `(${tipo})`);
      return 'handoff';
    }
    await salvar(ctx);
    return 'sem_texto_ignorada';
  };

  // Primeira mensagem de alguém elegível.
  const iniciar = async (ctx, texto) => {
    ctx.v.origem = detectarOrigem(texto);
    ctx.v.primeira_mensagem = String(texto || '').slice(0, 200);
    const idioma = detectarIdioma(texto);
    if (ehSair(texto)) {
      ctx.v.idioma = idioma || 'pt';
      await sair(ctx);
      return 'sair';
    }
    if (ehPedidoHumano(texto)) {
      ctx.v.idioma = idioma || null;
      await passarParaHumano(ctx, 'pediu_humano', texto);
      return 'handoff';
    }
    if (idioma) {
      ctx.v.idioma = idioma;
      ctx.v.idioma_origem = 'detectado';
      await enviar(ctx, 'M2', montarM2(idioma, false), null, listaDaEtapa(ETAPA.PERFIL, idioma));
      await aguardar(ctx, ETAPA.PERFIL, prazo(ctx, 'resposta'));
      return 'm2';
    }
    await enviar(ctx, 'M1', montarM1(), null, listaDaEtapa(ETAPA.IDIOMA, null));
    await aguardar(ctx, ETAPA.IDIOMA, prazo(ctx, 'resposta'));
    return 'm1';
  };

  // Resposta dentro de uma conversa em andamento (execução já travada).
  const responder = async (ctx, texto, tipo) => {
    // Execução sem etapa = a primeira mensagem não chegou a sair (queda no
    // meio ou falha de envio): começa de novo, como entrada.
    if (!ctx.v.etapa) return iniciar(ctx, texto);
    if (!temTexto(texto)) return semTextoNaConversa(ctx, tipo);
    if (ehSair(texto)) {
      await sair(ctx);
      return 'sair';
    }
    if (ehPedidoHumano(texto)) {
      await passarParaHumano(ctx, 'pediu_humano', texto);
      return 'handoff';
    }

    const etapa = ctx.v.etapa;
    if (etapa === ETAPA.CARD) {
      // Sem pergunta pendente: só dúvida de verdade chama a equipe.
      if (pareceDuvida(texto)) {
        await passarParaHumano(ctx, 'duvida_depois_do_card', texto);
        return 'handoff';
      }
      await salvar(ctx);
      return 'ignorada';
    }

    const pergunta = etapa === ETAPA.IDIOMA ? 'idioma' : etapa === ETAPA.PERFIL ? 'perfil' : 'lembrete';
    const escolha = interpretarResposta(pergunta, texto);
    if (!escolha) return respostaInvalida(ctx, texto);

    ctx.v.invalidas = 0;
    await evento(ctx, 'botao_clicado', { etapa, opcao: escolha });

    if (etapa === ETAPA.IDIOMA) {
      ctx.v.idioma = escolha;
      ctx.v.idioma_origem = 'escolhido';
      await enviar(ctx, 'M2', montarM2(escolha, true), null, listaDaEtapa(ETAPA.PERFIL, escolha));
      await aguardar(ctx, ETAPA.PERFIL, prazo(ctx, 'resposta'));
      return 'm2';
    }
    if (etapa === ETAPA.PERFIL) {
      ctx.v.perfil = escolha;
      await enviarCard(ctx);
      return 'm3';
    }
    // Lembrete de 24h (M4): 1 = dúvida → humano; 2 = agora não → M7 + nutrição.
    if (escolha === 'duvida') {
      await passarParaHumano(ctx, 'duvida_no_lembrete', texto);
      return 'handoff';
    }
    await enviar(ctx, 'M7', textosDo(ctx.v.idioma).m7);
    await encerrar(ctx, 'concluida', 'agora_nao', 'concluiu');
    await marcarNutricao(ctx);
    return 'm7';
  };

  // Conversa aberta: antes de qualquer resposta, as regras duras de novo —
  // descadastrado por outro caminho sai em silêncio; virou lead para na hora
  // (inclusive para não segurar o atendimento do lead novo); equipe assumiu, o bot sai.
  const continuar = async (ctx, texto, tipo) => {
    if (!ctx.teste) {
      if (contatoSaiu(ctx.contato)) {
        await encerrar(ctx, 'concluida', 'optout', 'concluiu');
        return 'optout';
      }
      const lead = await repo.buscarLead(ctx.telefone);
      if (lead) throw new VirouLead(lead.formSubmissionId);
    }
    if (await equipeAssumiu(ctx)) {
      await encerrar(ctx, 'concluida', 'equipe_assumiu', 'concluiu');
      return 'equipe_assumiu';
    }
    return responder(ctx, texto, tipo);
  };

  // Conversa encerrada que ainda aceita uma última resposta: terminou SEM a
  // pessoa decidir (lembrete final, "agora não" ou abandono) e há menos de 30
  // dias. Virou lead, saiu, foi para humano ou a equipe assumiu = o bot não volta.
  const reabrivel = (exec) => {
    const v = exec?.variaveis || {};
    if (v.handoff_em || !['sem_resposta_final', 'agora_nao', 'sem_resposta'].includes(v.motivo_fim)) return false;
    const fim = Date.parse(exec.concluida_em || '') || 0;
    return agora() - fim <= JANELA_RESPOSTA_TARDIA_MS;
  };

  // Mensagem de quem já passou pelo bot e a conversa terminou (reabrível).
  const posFim = async (ctx, texto, tipo) => {
    const motivo = ctx.v.motivo_fim;
    if (!ctx.teste) {
      if (contatoSaiu(ctx.contato)) {
        await salvar(ctx);
        return 'optout';
      }
      const lead = await repo.buscarLead(ctx.telefone);
      if (lead) throw new VirouLead(lead.formSubmissionId);
    }
    if (await equipeAssumiu(ctx)) {
      ctx.v.motivo_fim = 'equipe_assumiu';
      await salvar(ctx);
      return 'equipe_assumiu';
    }
    if (!temTexto(texto) && !MIDIA_PARA_EQUIPE.has(tipo)) {
      await salvar(ctx);
      return 'sem_texto_ignorada';
    }
    if (ehSair(texto)) {
      await sair(ctx);
      return 'sair';
    }
    // Abandonou uma pergunta e voltou com uma resposta válida: retoma de onde parou.
    if (motivo === 'sem_resposta' && ETAPAS_COM_PERGUNTA.has(ctx.v.etapa) && !ehPedidoHumano(texto)) {
      const pergunta = ctx.v.etapa === ETAPA.IDIOMA ? 'idioma' : ctx.v.etapa === ETAPA.PERFIL ? 'perfil' : 'lembrete';
      if (interpretarResposta(pergunta, texto)) {
        ctx.v.retomada_em = iso();
        ctx.reabrindo = true;
        await evento(ctx, 'resposta_recebida', { etapa: ctx.v.etapa, retomada: true });
        return responder(ctx, texto, tipo);
      }
    }
    // Toque em "Agora não" na lista do lembrete depois do fim: não é pedido de
    // atendimento. Depois do M7 (já disse "agora não") fica em silêncio; depois
    // do M5 recebe o M7 e entra na nutrição, como se tivesse tocado a tempo.
    if (ehToqueAgoraNao(texto) && (motivo === 'agora_nao' || motivo === 'sem_resposta_final')) {
      if (motivo === 'agora_nao') {
        await salvar(ctx);
        return 'agora_nao_repetido';
      }
      await enviar(ctx, 'M7', textosDo(ctx.v.idioma).m7);
      ctx.v.motivo_fim = 'agora_nao';
      await salvar(ctx);
      await evento(ctx, 'botao_clicado', { etapa: ctx.v.etapa, opcao: 'agora_nao', tardio: true });
      await marcarNutricao(ctx);
      return 'm7';
    }
    // Respondeu depois do fim (M5, M7 ou abandono): a equipe assume (M6).
    await passarParaHumano(ctx, 'resposta_depois_do_fim', temTexto(texto) ? texto : `(${tipo})`);
    return 'handoff';
  };

  const aberta = (exec) => STATUS_ABERTOS.has(exec?.status);
  // Falhou antes da primeira mensagem sair (ex.: Z-API fora): a pessoa ainda
  // não ouviu nada do bot — a próxima mensagem dela recomeça a conversa.
  const recomecavel = (exec) => exec?.status === 'erro' && !exec.variaveis?.ultimo_envio_at;

  /** Mensagem recebida no WhatsApp 1:1. { tratou:false } devolve o evento ao motor genérico. */
  const processarMensagem = async (entrada) => {
    for (let tentativa = 0; ; tentativa++) {
      const r = await tentarMensagem(entrada);
      if (!ACOES_REPETIR.has(r.acao) || tentativa >= ESPERAS_OCUPADA_MS.length) {
        return r.acao === 'erro_entrada' ? { ...r, acao: 'erro' } : r;
      }
      await esperar(ESPERAS_OCUPADA_MS[tentativa]);
    }
  };

  const tentarMensagem = async ({ externoId, texto, nome, messageId, ehLid, tipo }) => {
    const telefone = digitos(externoId);
    if (ehLid === true || telefone.length < TELEFONE_MIN || telefone.length > TELEFONE_MAX) {
      return { tratou: false, motivo: 'identificador_sem_telefone' };
    }

    let bot;
    let cfg;
    try {
      [bot, cfg] = await Promise.all([repo.lerBot(), repo.lerConfig()]);
    } catch (e) {
      log('WARN', 'chatbot_gate_leitura_falhou', { error: e.message });
      return { tratou: false, motivo: 'gate_indisponivel' }; // fail-closed
    }
    const teste = ehTestador(cfg, telefone);
    if (!gateLiberado(bot, cfg, teste)) return { tratou: false, motivo: 'bot_desligado' };
    // O CEO só conversa com o bot quando é número de teste (é ele quem testa).
    if (!teste && ceoChave && chaveTelefone(telefone) === ceoChave) return { tratou: false, motivo: 'numero_do_ceo' };

    try {
      return await conduzir({ bot, cfg, teste, telefone, texto: String(texto || ''), nome, messageId, tipo });
    } catch (e) {
      // Bot ligado: erro antes de travar a conversa NÃO devolve a mensagem ao
      // motor genérico (ele responderia por cima de uma conversa do bot).
      log('ERROR', 'chatbot_entrada_falhou', { error: e.message });
      return { tratou: true, acao: 'erro_entrada' };
    }
  };

  const conduzir = async ({ bot, cfg, teste, telefone, texto, nome, messageId, tipo }) => {
    const contato = await repo.obterContato(telefone, nome);
    if (!contato) throw new Error('contato_falhou');
    const anterior = await repo.ultimaExecucao(bot.id, contato.id);

    const reiniciar = teste && ehReiniciarTeste(texto);
    const ctxDe = (exec) => ({
      bot, cfg, teste, telefone, contato, exec,
      v: { ...(exec.variaveis || {}), ultimo_message_id: messageId || null },
    });
    const repetida = (exec) => Boolean(messageId) && exec?.variaveis?.ultimo_message_id === messageId;
    const doBot = (exec) => aberta(exec) || recomecavel(exec) || reabrivel(exec);

    if (anterior && !reiniciar) {
      if (doBot(anterior)) {
        if (repetida(anterior)) return { tratou: true, acao: 'repetida' };
        const exec = await repo.travarExecucao(anterior.id);
        if (!exec) return { tratou: true, acao: 'ocupada' };
        // Decide pela linha TRAVADA: a lida antes pode estar velha (outra
        // mensagem ou o tick de outro motor acabou de mexer nela).
        if (repetida(exec)) {
          await repo.liberarExecucao(exec.id);
          return { tratou: true, acao: 'repetida' };
        }
        const ctx = ctxDe(exec);
        if (aberta(exec) || recomecavel(exec)) return executar(ctx, () => continuar(ctx, texto, tipo));
        if (reabrivel(exec)) return executar(ctx, () => posFim(ctx, texto, tipo));
        await repo.liberarExecucao(exec.id);
      }
      // Encerrada de vez: o bot está fora; a mensagem segue o caminho normal.
      // (Número de teste começa outra conversa — é o "de novo" do teste.)
      if (!teste) return { tratou: false, motivo: 'bot_encerrado' };
    }

    if (reiniciar) {
      // #reiniciar (só número de teste): fecha a conversa atual e começa outra.
      if (anterior && aberta(anterior)) {
        await repo.salvarExecucao(anterior.id, {
          status: 'concluida', retomar_em: null, lock_until: null, concluida_em: iso(),
          variaveis: { ...(anterior.variaveis || {}), motivo_fim: 'reiniciado' },
        });
      }
      texto = '';
    } else if (!temTexto(texto) && !MIDIA_PARA_EQUIPE.has(tipo)) {
      // Figurinha/reação não abre conversa.
      return { tratou: false, motivo: 'sem_texto' };
    }

    // ── Entrada nova ──
    if (!teste) {
      if (contatoSaiu(contato)) return { tratou: true, acao: 'optout' };
      try {
        if (await repo.buscarLead(telefone)) return { tratou: false, motivo: 'ja_e_lead' };
        if (await repo.falouComEquipe(telefone, JANELA_EQUIPE_DIAS)) return { tratou: false, motivo: 'conversa_com_equipe' };
        const recentes = await repo.entradasUltimaHora(bot.id);
        if (recentes >= (Number(bot.limite_hora) || 60)) {
          log('WARN', 'chatbot_limite_hora', { recentes });
          return { tratou: false, motivo: 'limite_hora' };
        }
      } catch (e) {
        // Sem conseguir conferir as regras de entrada, o bot não entra.
        log('WARN', 'chatbot_elegibilidade_falhou', { error: e.message });
        return { tratou: false, motivo: 'elegibilidade_indisponivel' };
      }
    }

    const v = { programa: PROGRAMA, teste, invalidas: 0, ultimo_message_id: messageId || null };
    const exec = await repo.criarExecucao({
      botId: bot.id,
      contatoId: contato.id,
      dedupeKey: teste ? `${DEDUPE_KEY}_teste_${agora()}` : DEDUPE_KEY,
      variaveis: v,
      lockUntil: iso(LOCK_MS),
    });
    if (!exec) return { tratou: true, acao: 'duplicada' }; // outra mensagem simultânea já abriu
    const ctx = { bot, cfg, teste, telefone, contato, exec, v };
    return executar(ctx, async () => {
      await evento(ctx, 'entrou', { texto: texto.slice(0, 120), teste });
      return iniciar(ctx, texto);
    });
  };

  // Roda um passo de mensagem com a execução travada. Erro passageiro (RPC,
  // Z-API, rede) NÃO encerra a conversa: o estado fica, a trava sai e a próxima
  // mensagem (ou o tick) segue de onde parou.
  const executar = async (ctx, passo) => {
    const antes = JSON.parse(JSON.stringify(ctx.v));
    try {
      const acao = await passo();
      return { tratou: true, acao };
    } catch (e) {
      if (e instanceof VirouLead) {
        await encerrarVirouLead(ctx, e.formSubmissionId);
        return { tratou: true, acao: 'virou_lead' };
      }
      log('ERROR', 'chatbot_falhou', { execucao: ctx.exec.id, error: e.message });
      if (ctx.v.ultimo_envio_at !== antes.ultimo_envio_at) {
        await pararAposEnvio(ctx, e);
        return { tratou: true, acao: 'erro' };
      }
      // Nada saiu: volta ao estado de antes e segue de onde parou.
      ctx.v = antes;
      ctx.reabrindo = false; // retomada que falhou continua reabrível (mantém concluida_em)
      try {
        const patch = { erro: String(e.message).slice(0, 500) };
        // Sem prazo marcado (a 1ª mensagem nem saiu): dá um, para o tick fechar
        // a conversa se a pessoa não escrever de novo.
        if (!ctx.exec.retomar_em) patch.retomar_em = iso(prazo(ctx, 'resposta'));
        await salvar(ctx, patch);
        await evento(ctx, 'erro', { erro: String(e.message).slice(0, 300) });
      } catch (e2) {
        log('ERROR', 'chatbot_registro_erro_falhou', { error: e2.message });
      }
      return { tratou: true, acao: 'erro' };
    }
  };

  // Uma mensagem JÁ saiu e algo falhou depois (gravar o estado, avisar).
  // Tentar de novo arriscaria a mensagem errada (M5 para quem disse "agora
  // não", lembrete depois do M6): o bot para nesta conversa e a equipe é avisada.
  const pararAposEnvio = async (ctx, erro) => {
    ctx.reabrindo = false;
    ctx.v.motivo_fim = 'falha_apos_envio';
    try {
      await salvar(ctx, {
        status: 'erro', erro: String(erro.message).slice(0, 500), retomar_em: null, concluida_em: iso(),
      });
      await evento(ctx, 'erro', { erro: String(erro.message).slice(0, 300), apos_envio: true });
    } catch (e2) {
      log('ERROR', 'chatbot_registro_erro_falhou', { execucao: ctx.exec.id, error: e2.message });
    }
    try {
      const nome = ctx.contato?.nome ? `${ctx.contato.nome} (+${ctx.telefone})` : `+${ctx.telefone}`;
      await repo.notificarEquipe({
        titulo: `Chatbot parou na conversa com ${nome}`,
        mensagem: 'Uma mensagem do bot saiu, mas o sistema falhou logo depois. O bot não fala mais com esse contato — confira a conversa e siga por aqui.',
        link: '/whatsapp',
      });
    } catch (e3) {
      log('WARN', 'chatbot_aviso_engine_falhou', { error: e3.message });
    }
  };

  /** Tick: lembretes (24h e 3 dias) e abandono. Recebe a linha de fluxo_execucoes vencida. */
  const processarTick = async (linha) => {
    let bot;
    let cfg;
    let contato;
    try {
      [bot, cfg, contato] = await Promise.all([repo.lerBot(), repo.lerConfig(), repo.lerContato(linha.contato_id)]);
    } catch (e) {
      log('WARN', 'chatbot_tick_leitura_falhou', { error: e.message });
      return 'gate_indisponivel';
    }
    if (!contato) return 'sem_contato';
    const telefone = digitos(contato.externo_id);
    const teste = ehTestador(cfg, telefone);

    if (!gateLiberado(bot, cfg, teste)) {
      // Bot desligado: nada sai. Adia (só se ninguém estiver mexendo nela).
      await repo.adiarExecucao(linha.id, iso(ADIAMENTO_BOT_DESLIGADO_MS));
      return 'bot_desligado';
    }

    // A trava só pega a linha se ela AINDA está aberta e vencida: PRD e UAT
    // tickam a mesma tabela, e a lista do tick pode estar velha.
    const exec = await repo.travarExecucao(linha.id, { vencida: true });
    if (!exec) return 'ocupada';
    const vencida = aberta(exec) && exec.retomar_em && Date.parse(exec.retomar_em) <= agora();
    if (!vencida) {
      await repo.liberarExecucao(exec.id);
      return 'ja_tratada';
    }
    const ctx = { bot, cfg, teste, telefone, contato, exec, v: { ...(exec.variaveis || {}) } };
    return executarTick(ctx);
  };

  const passoTick = async (ctx) => {
    const etapa = ctx.v.etapa;
    if (!ctx.teste && contatoSaiu(ctx.contato)) {
      await encerrar(ctx, 'concluida', 'optout', 'concluiu');
      return 'optout';
    }
    // A 1ª mensagem nunca saiu e a pessoa não voltou: fecha sem enviar nada.
    if (!etapa) {
      await encerrar(ctx, 'erro', 'nao_comecou', 'concluiu');
      return 'nao_comecou';
    }
    // Pergunta sem resposta no prazo: abandono silencioso (nada é enviado).
    if (ctx.exec.status === 'aguardando_resposta' && (etapa === ETAPA.IDIOMA || etapa === ETAPA.PERFIL)) {
      await encerrar(ctx, 'abandonada', 'sem_resposta', 'abandonou', { etapa });
      return 'abandonou';
    }
    // Lembrete que perdeu a hora (bot desligado, tick parado) não sai
    // atrasado — a conversa fecha em silêncio.
    const vence = Date.parse(ctx.v.vence_em || ctx.exec.retomar_em || '') || agora();
    const atraso = agora() - vence;
    if (atraso > ATRASO_MAX_MS) {
      await encerrar(ctx, 'concluida', 'atrasado', 'concluiu', { atraso_min: Math.round(atraso / MIN) });
      return 'atrasado';
    }
    if (await equipeAssumiu(ctx)) {
      await encerrar(ctx, 'concluida', 'equipe_assumiu', 'concluiu');
      return 'equipe_assumiu';
    }
    if (etapa === ETAPA.CARD) {
      const card = montarCard(ctx.v.idioma, ctx.v.link_url);
      if (ctx.cfg?.opcoes_clicaveis === true) {
        await enviar(ctx, 'M4', montarM4Card(ctx.v.idioma, ctx.v.link_url), card);
        // O lembrete (card) já saiu: a pergunta é melhor esforço. Uma falha
        // passageira aqui não pode encerrar a conversa nem reenviar o card —
        // a pessoa ainda pode responder livre, e o M5 sai no prazo.
        try {
          await enviar(ctx, 'M4_opcoes', montarM4Pergunta(ctx.v.idioma), null, listaDaEtapa(ETAPA.LEMBRETE, ctx.v.idioma));
        } catch (e) {
          if (e instanceof VirouLead) throw e;
          log('WARN', 'chatbot_pergunta_m4_falhou', { execucao: ctx.exec.id, error: e.message });
        }
      } else {
        await enviar(ctx, 'M4', montarM4(ctx.v.idioma, ctx.v.link_url), card);
      }
      ctx.v.lembrete1_em = iso();
      ctx.v.invalidas = 0;
      ctx.v.tentativas_envio = 0;
      await aguardar(ctx, ETAPA.LEMBRETE, prazo(ctx, 'lembrete2'));
      return 'm4';
    }
    if (etapa === ETAPA.LEMBRETE) {
      await enviar(ctx, 'M5', montarM5(ctx.v.idioma, ctx.v.link_url), montarCard(ctx.v.idioma, ctx.v.link_url));
      ctx.v.lembrete2_em = iso();
      await encerrar(ctx, 'concluida', 'sem_resposta_final', 'concluiu');
      return 'm5';
    }
    await encerrar(ctx, 'concluida', 'etapa_desconhecida', 'concluiu', { etapa });
    return 'etapa_desconhecida';
  };

  // Falha no tick (Z-API fora, RPC fora): tenta de novo em 30 min, até 6 vezes;
  // depois fecha como erro. Nunca perde o lembrete por uma queda passageira.
  const executarTick = async (ctx) => {
    const antes = JSON.parse(JSON.stringify(ctx.v));
    try {
      return await passoTick(ctx);
    } catch (e) {
      try {
        if (e instanceof VirouLead) {
          await encerrarVirouLead(ctx, e.formSubmissionId);
          return 'virou_lead';
        }
        if (ctx.v.ultimo_envio_at !== antes.ultimo_envio_at) {
          log('ERROR', 'chatbot_falhou_apos_envio', { execucao: ctx.exec.id, error: e.message });
          await pararAposEnvio(ctx, e);
          return 'erro';
        }
        ctx.v = antes;
        ctx.v.tentativas_envio = (Number(ctx.v.tentativas_envio) || 0) + 1;
        if (ctx.v.tentativas_envio >= MAX_TENTATIVAS_ENVIO) {
          log('ERROR', 'chatbot_tick_desistiu', { execucao: ctx.exec.id, error: e.message });
          ctx.v.motivo_fim = 'falha_no_envio';
          await salvar(ctx, { status: 'erro', erro: String(e.message).slice(0, 500), retomar_em: null, concluida_em: iso() });
          await evento(ctx, 'erro', { erro: String(e.message).slice(0, 300) });
          return 'erro';
        }
        log('WARN', 'chatbot_lembrete_adiado', { execucao: ctx.exec.id, error: e.message });
        await salvar(ctx, { retomar_em: iso(RETRY_ENVIO_MS) });
        return 'adiado';
      } catch (e2) {
        log('ERROR', 'chatbot_tick_registro_falhou', { execucao: ctx.exec.id, error: e2.message });
        return 'erro';
      }
    }
  };

  return { processarMensagem, processarTick };
}

// ════════════════════════════════════════════════════════════════
// Acesso a dados via PostgREST (service role, schema public).
// ════════════════════════════════════════════════════════════════
function criarRepoSupabase({ sb, obterContato, log = () => {}, agora = () => Date.now() }) {
  const cache = { bot: { v: undefined, em: 0 }, cfg: { v: undefined, em: 0 } };
  const iso = (ms = 0) => new Date(agora() + ms).toISOString();
  const tail8 = (telefone) => digitos(telefone).slice(-8);

  const comCache = async (chave, carregar) => {
    const c = cache[chave];
    if (c.v !== undefined && agora() - c.em < CACHE_TTL_MS) return c.v;
    const v = await carregar();
    cache[chave] = { v, em: agora() };
    return v;
  };

  return {
    lerBot: () =>
      comCache('bot', async () => {
        const rows = await sb(
          `fluxos?gatilho=eq.${GATILHO_BOT}&deleted_at=is.null&select=id,ativo,limite_hora&order=created_at.asc&limit=1`
        );
        return rows[0] || null;
      }),

    lerConfig: () =>
      comCache('cfg', async () => {
        const rows = await sb(`configuracoes_sistema?chave=eq.${CONFIG_CHAVE}&select=valor`);
        return normalizarConfig(rows[0]?.valor);
      }),

    obterContato: (telefone, nome) => obterContato('whatsapp', telefone, nome, null),

    lerContato: async (id) => {
      const rows = await sb(`fluxo_contatos?id=eq.${id}&select=*`);
      return rows[0] || null;
    },

    ultimaExecucao: async (botId, contatoId) => {
      const rows = await sb(
        `fluxo_execucoes?fluxo_id=eq.${botId}&contato_id=eq.${contatoId}&select=*&order=iniciada_em.desc&limit=1`
      );
      return rows[0] || null;
    },

    criarExecucao: async ({ botId, contatoId, dedupeKey, variaveis, lockUntil }) => {
      try {
        const rows = await sb('fluxo_execucoes', {
          method: 'POST',
          prefer: 'return=representation',
          body: {
            fluxo_id: botId,
            contato_id: contatoId,
            status: 'ativa',
            dedupe_key: dedupeKey,
            variaveis,
            lock_until: lockUntil,
          },
        });
        return rows[0] || null;
      } catch (e) {
        if (/duplicate key|23505|409/i.test(e.message)) return null;
        throw e;
      }
    },

    // CAS: só quem crava o lock segue (lock livre ou vencido). `vencida` (tick)
    // exige também que a linha AINDA esteja aberta e vencida — outro motor pode
    // ter acabado de mandar o lembrete.
    travarExecucao: async (id, { vencida = false } = {}) => {
      const agoraIso = iso();
      const filtroTick = vencida ? `&status=in.(ativa,aguardando_resposta)&retomar_em=lte.${agoraIso}` : '';
      const rows = await sb(
        `fluxo_execucoes?id=eq.${id}&or=(lock_until.is.null,lock_until.lt.${agoraIso})${filtroTick}`,
        { method: 'PATCH', prefer: 'return=representation', body: { lock_until: iso(LOCK_MS) } }
      );
      return rows[0] || null;
    },

    liberarExecucao: (id) => sb(`fluxo_execucoes?id=eq.${id}`, { method: 'PATCH', body: { lock_until: null } }),

    // Bot desligado no tick: empurra o prazo — só se ninguém estiver com ela e ela ainda estiver vencida.
    adiarExecucao: (id, retomarEm) => {
      const agoraIso = iso();
      return sb(
        `fluxo_execucoes?id=eq.${id}&or=(lock_until.is.null,lock_until.lt.${agoraIso})&retomar_em=lte.${agoraIso}`,
        { method: 'PATCH', body: { retomar_em: retomarEm } }
      );
    },

    salvarExecucao: (id, patch) => sb(`fluxo_execucoes?id=eq.${id}`, { method: 'PATCH', body: patch }),

    // Lead em QUALQUER status, família ou responsável cadastrados. A RPC compara
    // só os dígitos (telefone gravado com máscara não escapa do LIKE).
    buscarLead: async (telefone) => {
      const tail = tail8(telefone);
      if (tail.length < 8) return { formSubmissionId: null }; // sem como conferir = trata como lead
      const rows = await sb('rpc/chatbot_buscar_lead', { method: 'POST', body: { p_tail: tail } });
      const r = Array.isArray(rows) ? rows[0] : null;
      return r ? { formSubmissionId: r.form_submission_id || null, origem: r.origem } : null;
    },

    falouComEquipe: async (telefone, dias) => {
      const tail = tail8(telefone);
      const desde = iso(-dias * DIA);
      const rows = await sb(
        `whatsapp_mensagens?from_me=is.true&is_grupo=not.is.true&phone=like.*${tail}&created_at=gte.${desde}&select=id&limit=1`
      );
      return rows.length > 0;
    },

    equipeFalouDesde: async (telefone, desdeIso) => {
      const tail = tail8(telefone);
      if (tail.length < 8 || !desdeIso) return false;
      const rows = await sb(
        `whatsapp_mensagens?from_me=is.true&is_grupo=not.is.true&phone=like.*${tail}` +
          `&created_at=gt.${encodeURIComponent(desdeIso)}&select=id&limit=1`
      );
      return rows.length > 0;
    },

    entradasUltimaHora: async (botId) => {
      const rows = await sb(`fluxo_execucoes?fluxo_id=eq.${botId}&iniciada_em=gte.${iso(-HORA)}&select=id`);
      return rows.length;
    },

    marcarOptout: (contatoId) =>
      sb(`fluxo_contatos?id=eq.${contatoId}`, { method: 'PATCH', body: { optin: false, optout_at: iso() } }),

    adicionarTag: async (contato, tag) => {
      const tags = [...new Set([...(Array.isArray(contato.tags) ? contato.tags : []), tag])];
      await sb(`fluxo_contatos?id=eq.${contato.id}`, { method: 'PATCH', body: { tags } });
      contato.tags = tags;
    },

    criarLinkCurto: async ({ slug, destino, titulo, utm_content, utm_term }) => {
      try {
        await sb('links_curtos', {
          method: 'POST',
          prefer: 'return=minimal',
          body: {
            slug,
            destino,
            titulo,
            utm_source: 'whatsapp',
            utm_medium: 'chatbot',
            utm_campaign: 'boas_vindas',
            utm_content,
            utm_term,
          },
        });
        return true;
      } catch (e) {
        if (!/409|23505|duplicate key/i.test(e.message)) throw e;
        // Slug já existe: vale só se for o link DESTA conversa (retry); colisão
        // com outro link = card sai com a URL longa.
        const rows = await sb(`links_curtos?slug=eq.${encodeURIComponent(slug)}&select=destino`);
        return rows[0]?.destino === destino;
      }
    },

    notificarEquipe: async ({ titulo, mensagem, link }) => {
      const destinatarios = await sb('user_profiles?papel=in.(ceo,cto)&ativo=eq.true&select=id');
      for (const d of destinatarios) {
        try {
          await sb('notificacoes', {
            method: 'POST',
            prefer: 'return=minimal',
            body: { destinatario_id: d.id, titulo, mensagem, tipo: 'chatbot_boas_vindas', severidade: 'alta', link },
          });
        } catch (e) {
          log('WARN', 'chatbot_notificacao_falhou', { error: e.message });
        }
      }
    },
  };
}

module.exports = {
  criarBot,
  criarRepoSupabase,
  ehExecucaoDoBot,
  // funções puras — expostas para o guard de CI
  interpretarResposta,
  numeroEscolhido,
  detectarIdioma,
  detectarOrigem,
  ehSair,
  ehPedidoHumano,
  pareceDuvida,
  gateLiberado,
  ehTestador,
  normalizarConfig,
  urlFormulario,
  slugDoLink,
  montarM1,
  montarM2,
  montarM3,
  montarM4,
  montarM5,
  montarM9,
  TEXTOS,
  ETAPA,
  PROGRAMA,
  GATILHO_BOT,
  CONFIG_CHAVE,
  PERFIS,
};
