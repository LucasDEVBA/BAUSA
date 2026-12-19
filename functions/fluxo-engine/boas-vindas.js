'use strict';

/**
 * Chatbot de boas-vindas do WhatsApp — o fluxo validado pelo CEO em 09/12/2026
 * e revisto em 17–18/12 (quadro "Chatbot de WhatsApp — fluxo de boas-vindas").
 * Leva quem chega pelo WhatsApp até a Avaliação Estratégica (formulário),
 * responde as dúvidas frequentes (M8) e sai de cena assim que a pessoa vira lead.
 *
 * O canal é 100% AUTOMÁTICO (decisão do CEO, 17/12): ninguém da equipe é
 * chamado. Pedido de atendente, áudio e a 3ª resposta fora das opções recebem
 * o M6, que explica que o atendimento individual é a Reunião Estratégica.
 *
 * Roda DENTRO do fluxo-engine (mesma entrada do zapi-inbox, mesmo tick, mesmas
 * tabelas fluxo_*), mas com regras próprias — não é um fluxo de blocos:
 * idioma, regras globais (atendente/SAIR/fora das opções) e "virou lead → para"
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
 *   6. Lembrete (M4/M5) só sai entre 9h e 20h de Brasília (fora do teste
 *      acelerado). Caiu fora da janela, espera a próxima abertura.
 */

const TEXTOS = require('./boas-vindas-textos.json');

const PROGRAMA = 'boas_vindas';
const GATILHO_BOT = 'boas_vindas';
const CONFIG_CHAVE = 'chatbot_boas_vindas';
const DEDUPE_KEY = 'boas_vindas';
const IDIOMAS = ['pt', 'en', 'es'];
const PERFIS = ['pai', 'atleta', 'coach', 'duvida'];
const DUVIDAS = ['processo', 'escolas', 'escolha', 'bolsas', 'investimento', 'idade', 'adaptacao', 'outra'];

const ETAPA = Object.freeze({
  IDIOMA: 'idioma',
  PERFIL: 'perfil',
  DUVIDAS: 'duvidas',
  CARD: 'card_enviado',
  LEMBRETE: 'lembrete_24h',
});
const ETAPAS_COM_PERGUNTA = new Set([ETAPA.IDIOMA, ETAPA.PERFIL, ETAPA.DUVIDAS, ETAPA.LEMBRETE]);
const PERGUNTA_DA_ETAPA = {
  [ETAPA.IDIOMA]: 'idioma',
  [ETAPA.PERFIL]: 'perfil',
  [ETAPA.DUVIDAS]: 'duvidas',
  [ETAPA.LEMBRETE]: 'lembrete',
};
const STATUS_ABERTOS = new Set(['ativa', 'aguardando_resposta']);

const MIN = 60_000;
const HORA = 60 * MIN;
const DIA = 24 * HORA;

// Prazos validados no quadro: 48h sem responder uma pergunta = abandono;
// lembrete 24h depois do último card; lembrete final 3 dias depois do lembrete.
const PRAZOS_MS = { resposta: 48 * HORA, lembrete1: 24 * HORA, lembrete2: 72 * HORA };
// Número de teste com "teste acelerado": o mesmo fluxo em minutos (o tick
// roda a cada 5 min, então na prática cada passo leva de 5 a 10 min).
const PRAZOS_TESTE_MS = { resposta: 10 * MIN, lembrete1: 3 * MIN, lembrete2: 6 * MIN };
// Lembrete só em horário comercial de Brasília (o Brasil não tem mais horário
// de verão: UTC−3 o ano todo). Resposta à pessoa sai a qualquer hora (24/7).
const JANELA_LEMBRETE = { inicio: 9, fim: 20 };
const FUSO_BRASILIA_MS = -3 * HORA;

const LOCK_MS = 2 * MIN;
// Mensagens em rajada ("Olá" + "tudo bem?") chegam antes da pessoa ler a
// pergunta — resposta inválida nesse intervalo é ignorada, não vira M9.
const RAJADA_MS = 15_000;
// Lembrete muito atrasado (bot ficou desligado, tick parado) não sai fora de
// hora: a conversa é encerrada em silêncio. Conta a partir do prazo JÁ
// ajustado à janela — o lembrete empurrado para as 9h não é "atrasado".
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
// Fora das opções: 1ª vez M9 (repete as opções), 2ª vez M8 (dúvidas),
// 3ª vez M6 e a conversa encerra.
const INVALIDAS_PARA_DUVIDAS = 2;
const MAX_INVALIDAS = 3;
const TELEFONE_MIN = 10;
const TELEFONE_MAX = 13; // ≥14 dígitos = provável LID do WhatsApp novo
const CACHE_TTL_MS = 60_000;

const SITE = 'https://www.bolsaatletausa.com';
const CARD_IMAGEM = `${SITE}/og-logo.jpg`;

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
  perfil: PERFIS,
  duvidas: DUVIDAS,
  lembrete: ['duvida', 'agora_nao'],
};

// Ordem de CASAMENTO (não a das opções): o mais específico primeiro —
// "sou mãe de um atleta" é pai; "sou técnico, tenho atletas" é coach.
const ALIASES = {
  // Sem siglas de 2 letras: "en"/"es" são palavras comuns em espanhol.
  idioma: [
    ['pt', ['portugues', 'portuguese', 'brasil', 'brazil']],
    ['en', ['english', 'ingles']],
    ['es', ['espanol', 'spanish', 'espanhol', 'castellano']],
  ],
  perfil: [
    // "pais" ficou de fora: sem acento casa com "país" ("moro em outro país").
    ['pai', ['pai', 'mae', 'responsavel', 'parent', 'father', 'mother', 'dad', 'mom', 'guardian',
      'padre', 'madre', 'papa', 'mama', 'tutor', 'filho', 'filha', 'filhos', 'filhas', 'son', 'daughter',
      'sons', 'daughters', 'hijo', 'hija', 'hijos', 'hijas']],
    // Só termos de quem fala POR uma instituição — "escola"/"clube" aparecem
    // na boca de qualquer pai e não entram.
    ['coach', ['coach', 'treinador', 'treinadora', 'tecnico', 'instituicao', 'represento', 'olheiro', 'scout',
      'institution', 'represent', 'entrenador', 'entrenadora', 'institucion', 'agente', 'agent', 'empresario',
      'empresaria', 'representante']],
    ['atleta', ['atleta', 'athlete', 'jogador', 'jogadora', 'player', 'jugador', 'jugadora']],
    ['duvida', ['duvida', 'pergunta', 'question', 'duda', 'saber mais', 'quero saber', 'learn more', 'saber mas',
      'quiero saber', 'mais informacoes', 'more information', 'mas informacion']],
  ],
  duvidas: [
    ['outra', ['outra duvida', 'outra pergunta', 'another question', 'other question', 'otra duda', 'otra pregunta']],
    ['investimento', ['investimento', 'preco', 'valor', 'valores', 'custa', 'custo', 'price', 'cost', 'investment',
      'how much', 'precio', 'costo', 'inversion', 'cuanto cuesta']],
    ['idade', ['idade', 'age', 'edad', 'quantos anos', 'how old']],
    ['adaptacao', ['adaptacao', 'adaptation', 'adapting', 'adapt', 'adaptacion']],
    ['bolsas', ['bolsa', 'bolsas', 'scholarship', 'scholarships', 'beca', 'becas']],
    ['escolha', ['escolher', 'escolhem', 'escola certa', 'choose', 'choosing', 'right school', 'elegir', 'eligen',
      'colegio adecuado']],
    ['escolas', ['escolas', 'quais escolas', 'schools', 'which schools', 'colegios', 'universidades', 'universities']],
    ['processo', ['processo', 'process', 'proceso', 'como funciona', 'how does it work', 'how it works']],
  ],
  lembrete: [
    ['duvida', ['duvida', 'pergunta', 'question', 'duda']],
    ['agora_nao', ['agora nao', 'nao agora', 'not now', 'ahora no', 'depois', 'mais tarde', 'later', 'despues']],
  ],
};

const BANDEIRAS = [
  ['pt', ['🇧🇷', '🇵🇹']],
  ['en', ['🇺🇸', '🇬🇧']],
  ['es', ['🇪🇸', '🇲🇽', '🇦🇷', '🇨🇴', '🇨🇱', '🇵🇪', '🇺🇾', '🇵🇾']],
];

const NUMERO_INICIAL = /^(?:op(?:cao|tion|cion)\s*)?([1-9])(?![0-9])/;

/** Número escolhido ("2", "2.", "2)", "2️⃣", "opção 2") — null se não começar por um. */
const numeroEscolhido = (texto) => {
  const m = semAcento(texto).trim().match(NUMERO_INICIAL);
  return m ? Number(m[1]) : null;
};

/** O que vem depois do número ("2 filhos" → "filhos"); '' quando é só o número. */
const restoDoNumero = (texto) => palavras(semAcento(texto).trim().replace(NUMERO_INICIAL, ''));

/** Número sozinho — "2 filhos" não é a opção 2. */
const numeroPuro = (texto) => (numeroEscolhido(texto) !== null && !restoDoNumero(texto) ? numeroEscolhido(texto) : null);

// O que a pessoa pode tocar na lista ou copiar, em qualquer idioma: o texto
// inteiro da opção ou o rótulo curto da lista clicável.
const rotulosDe = (pergunta, idioma) => {
  const t = TEXTOS[idioma];
  if (pergunta === 'idioma') return [TEXTOS.opcoes_idioma];
  if (pergunta === 'perfil') return [t.opcoes_perfil, t.lista_perfil];
  if (pergunta === 'duvidas') return [t.opcoes_duvidas, t.lista_duvidas];
  return [t.opcoes_m4];
};

const opcaoPeloRotulo = (pergunta, texto) => {
  const alvo = palavras(texto);
  const ordem = OPCOES_ORDEM[pergunta];
  if (!alvo || !ordem) return null;
  for (const idioma of IDIOMAS) {
    for (const rotulos of rotulosDe(pergunta, idioma)) {
      const i = rotulos.findIndex((r) => palavras(r) === alvo);
      if (i >= 0 && i < ordem.length) return ordem[i];
    }
  }
  return null;
};

// O nome da marca não é tema de dúvida: "Bolsa Atleta USA é confiável?" não fala de bolsas.
const semMarca = (texto) => palavras(texto).replace(/\bbolsa atleta(?: usa)?\b/g, ' ');

const opcaoPorPalavra = (pergunta, texto) => {
  const alvo = pergunta === 'duvidas' ? semMarca(texto) : texto;
  for (const [chave, lista] of ALIASES[pergunta] || []) {
    if (lista.some((a) => contemFrase(alvo, a))) return chave;
  }
  return null;
};

/** Devolve a chave da opção (ex.: 'pt', 'pai', 'investimento', 'agora_nao') ou null (fora das opções). */
const interpretarResposta = (pergunta, texto) => {
  const ordem = OPCOES_ORDEM[pergunta];
  if (!ordem) return null;
  const tocada = opcaoPeloRotulo(pergunta, texto);
  if (tocada) return tocada;
  const n = numeroEscolhido(texto);
  if (n !== null) {
    const opcao = n <= ordem.length ? ordem[n - 1] : null;
    const resto = restoDoNumero(texto);
    // "2" ou a linha copiada ("2 Sou atleta"); "2 filhos" segue para as palavras.
    if (!resto || (opcao && opcaoPeloRotulo(pergunta, resto) === opcao)) return opcao;
  }
  if (pergunta === 'idioma') {
    const bruto = String(texto || '');
    for (const [idioma, flags] of BANDEIRAS) if (flags.some((f) => bruto.includes(f))) return idioma;
  }
  return opcaoPorPalavra(pergunta, texto);
};

/** Tema de dúvida escrito ou tocado SEM número ("quanto custa?", toque antigo na lista). */
const temaDaDuvida = (texto) => opcaoPeloRotulo('duvidas', texto) || opcaoPorPalavra('duvidas', texto);

const PALAVRAS_SAIR = new Set(['sair', 'stop', 'salir']);
const FRASES_SAIR = new Set([
  'quero sair', 'pare', 'parar', 'para de mandar', 'pare de mandar', 'nao quero receber', 'nao quero mais',
  'descadastrar', 'remover', 'cancelar', 'unsubscribe', 'please stop', 'stop please',
  'no quiero recibir', 'dejar de recibir', 'no quiero mas', 'cancelar suscripcion',
]);
// O que pode acompanhar a palavra: "sair por favor", "stop it", "salir ya".
const COMPLEMENTOS_SAIR = new Set([
  'por', 'favor', 'pf', 'pfv', 'pfvr', 'agora', 'ja', 'obrigado', 'obrigada', 'daqui', 'da', 'lista',
  'please', 'pls', 'now', 'it', 'thanks', 'ya', 'gracias', 'porfa',
]);
/** Pedido de descadastro: a palavra sozinha, ela + até 2 palavras de pedido ("sair por favor") ou uma frase curta conhecida. */
const ehSair = (texto) => {
  const p = palavras(texto);
  if (!p || /[?¿]/.test(String(texto || ''))) return false;
  const [primeira, ...resto] = p.split(' ');
  if (PALAVRAS_SAIR.has(primeira) && resto.length <= 2 && resto.every((w) => COMPLEMENTOS_SAIR.has(w))) return true;
  return FRASES_SAIR.has(p);
};

/** Idioma da própria palavra de saída — o M10 sai no idioma em que a pessoa pediu. */
const idiomaDoSair = (texto) => {
  const p = palavras(texto);
  if (/^(sair|parar|pare|descadastrar|remover|quero sair|nao quero)\b/.test(p)) return 'pt';
  if (/^(salir|no quiero|dejar de)\b/.test(p)) return 'es';
  if (/^(stop|unsubscribe|please stop)\b/.test(p)) return 'en';
  return null;
};

const FRASES_HUMANO = [
  'atendente', 'humano', 'falar com alguem', 'falar com uma pessoa', 'falar com pessoa',
  'pessoa real', 'quero falar com', 'falar com voces',
  'human', 'real person', 'talk to someone', 'talk to a person', 'speak to someone',
  'speak with someone', 'agent', 'representative',
  'hablar con alguien', 'hablar con una persona', 'persona real', 'quiero hablar con', 'asesor', 'agente',
];
// "Sou agente de atletas" / "I'm a player agent" se apresenta — não pede atendente.
const SE_APRESENTA_AGENTE = /\b(sou|soy|im|i m|i am)\b(?: \w+){0,3} (agente|agent|empresario|empresaria|representante)\b/;
const ehPedidoHumano = (texto) =>
  !SE_APRESENTA_AGENTE.test(palavras(texto)) && FRASES_HUMANO.some((f) => contemFrase(texto, f));

const PALAVRAS_DUVIDA = [
  'quanto', 'quanta', 'como', 'qual', 'quais', 'onde', 'quando', 'porque', 'por que', 'pq',
  'duvida', 'pergunta', 'preco', 'valor', 'custa', 'custo',
  'what', 'how', 'which', 'where', 'when', 'why', 'price', 'cost', 'question',
  'cuanto', 'cuanta', 'cual', 'donde', 'cuando', 'precio', 'costo', 'duda',
];
// Agradecimento que puxa a frase ("Obrigado, quando der eu preencho"): sem "?", não é dúvida.
const INICIO_CORTESIA = new Set([
  'ok', 'okay', 'obrigado', 'obrigada', 'obg', 'valeu', 'vlw', 'blz', 'beleza', 'certo', 'perfeito', 'entendi',
  'combinado', 'otimo', 'show', 'top', 'thanks', 'thank', 'great', 'gracias', 'perfecto', 'listo', 'vale',
]);
/** Depois do card, só dúvida de verdade abre o M8 — "ok, obrigado" fica sem resposta. */
const pareceDuvida = (texto) => {
  if (/[?¿]/.test(String(texto || ''))) return true;
  if (INICIO_CORTESIA.has(palavras(texto).split(' ')[0])) return false;
  return PALAVRAS_DUVIDA.some((p) => contemFrase(texto, p)) || ehPedidoHumano(texto);
};

// Agradecimento/confirmação curta depois do fim: não pede resposta do bot.
const PALAVRAS_CORTESIA = new Set([
  'ok', 'okay', 'okey', 'obrigado', 'obrigada', 'obg', 'brigado', 'brigada', 'valeu', 'vlw', 'blz', 'beleza',
  'certo', 'show', 'top', 'otimo', 'otima', 'perfeito', 'entendi', 'entendido', 'combinado', 'muito', 'mt',
  'sim', 'ta', 'bom', 'legal', 'tudo', 'bem', 'e', 'voce', 'vc', 'pra', 'por', 'enquanto', 'agradeco',
  'thanks', 'thank', 'you', 'thx', 'great', 'cool', 'yes', 'so', 'much', 'very',
  'gracias', 'vale', 'perfecto', 'listo', 'genial', 'muchas', 'si', 'de', 'nada',
]);
const ehCortesia = (texto) => {
  const lista = palavras(texto).split(' ').filter(Boolean);
  if (lista.length === 0) return true; // só emoji (👍🙏)
  return lista.length <= 5 && lista.every((p) => PALAVRAS_CORTESIA.has(p));
};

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

/** Idioma provável da mensagem; null quando não há sinal claro. */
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

/** DDI 55 + DDD + número (12 ou 13 dígitos), lido do número CRU — sem completar nada. */
const ehNumeroBrasil = (telefone) => {
  const d = digitos(telefone);
  return d.startsWith('55') && (d.length === 12 || d.length === 13);
};

// A mensagem pronta de cada link wa.me (textos.entradas). A pessoa pode
// acrescentar algo no fim ("... Meu nome é Ana"): vale se COMEÇA pelo texto.
const ENTRADAS = Object.entries(TEXTOS.entradas || {}).flatMap(([origem, porIdioma]) =>
  Object.entries(porIdioma).map(([idioma, texto]) => ({ origem, idioma, alvo: palavras(texto) })));

/** { origem, idioma } quando a mensagem é a de um link de entrada; senão null. */
const entradaDoLink = (texto) => {
  const p = palavras(texto);
  if (!p) return null;
  const achou = ENTRADAS.find((e) => p === e.alvo || p.startsWith(`${e.alvo} `));
  return achou ? { origem: achou.origem, idioma: achou.idioma } : null;
};

// Regra de idioma combinada com o CEO (18/12):
//   veio por um link de entrada (a mensagem pronta) → o idioma do link;
//   sem link e número +55 → português direto;
//   sem link e número de fora → pergunta o idioma (M1).
// Palavra solta ("Hi", "vi o anúncio") NÃO é link: um +55 que escreve "Hi" segue em português.
const idiomaDeEntrada = (texto, telefone) => {
  const link = entradaDoLink(texto);
  if (link) return link.idioma;
  if (ehNumeroBrasil(telefone)) return 'pt';
  return null;
};

// ─── Janela dos lembretes (9h–20h de Brasília) ───────────────────
/** O próprio instante se estiver dentro da janela; senão a próxima abertura (9h). */
const ajustarJanela = (ms) => {
  const local = new Date(ms + FUSO_BRASILIA_MS);
  const hora = local.getUTCHours();
  if (hora >= JANELA_LEMBRETE.inicio && hora < JANELA_LEMBRETE.fim) return ms;
  const abertura =
    Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), JANELA_LEMBRETE.inicio) -
    FUSO_BRASILIA_MS;
  return hora < JANELA_LEMBRETE.inicio ? abertura : abertura + DIA;
};
const dentroDaJanela = (ms) => ajustarJanela(ms) === ms;

// ─── Montagem das mensagens ──────────────────────────────────────
const textosDo = (idioma) => TEXTOS[IDIOMAS.includes(idioma) ? idioma : 'pt'];

/** Link fixo da Avaliação Estratégica (criado no encurtador do Engine), um por idioma. */
const linkAvaliacao = (idioma) => TEXTOS.links_avaliacao[IDIOMAS.includes(idioma) ? idioma : 'pt'];

const listaOpcoes = (opcoes) => opcoes.map((o, i) => `${i + 1} ${o}`).join('\n');

const opcoesDaEtapa = (etapa, idioma) => {
  if (etapa === ETAPA.IDIOMA) return TEXTOS.opcoes_idioma;
  if (etapa === ETAPA.PERFIL) return textosDo(idioma).opcoes_perfil;
  if (etapa === ETAPA.DUVIDAS) return textosDo(idioma).opcoes_duvidas;
  if (etapa === ETAPA.LEMBRETE) return textosDo(idioma).opcoes_m4;
  return [];
};

const montarM1 = () => `${TEXTOS.m1}\n\n${listaOpcoes(TEXTOS.opcoes_idioma)}`;

const montarM2 = (idioma, aposM1) => {
  const t = textosDo(idioma);
  const corpo = aposM1 && t.m2_apos_m1 ? t.m2_apos_m1 : t.m2_direto;
  return `${corpo}\n\n${listaOpcoes(t.opcoes_perfil)}`;
};

// Mensagem com card: o texto, o link (a Z-API só monta o card clicável se o
// link estiver no texto) e o fecho.
const comLink = (antes, idioma, depois) => `${antes}\n\n${linkAvaliacao(idioma)}\n\n${depois}`;

const montarM3 = (idioma, perfil) => {
  const t = textosDo(idioma);
  return comLink(t[`m3_${perfil}`], idioma, t.m3_depois);
};

const montarCoach = (idioma) => textosDo(idioma).m3_coach;

const montarM8 = (idioma) => {
  const t = textosDo(idioma);
  return `${t.m8}\n\n${listaOpcoes(t.opcoes_duvidas)}`;
};

const montarRespostaDuvida = (idioma, tema) => {
  const t = textosDo(idioma);
  return comLink(t.m8_respostas[DUVIDAS.indexOf(tema)], idioma, t.m8_depois);
};

const montarM4 = (idioma) => {
  const t = textosDo(idioma);
  return comLink(t.m4_antes, idioma, `${t.m4_depois}\n${listaOpcoes(t.opcoes_m4)}`);
};

// Com a lista ligada, o lembrete sai em duas mensagens: o card (o link
// continua com prévia) e a pergunta com a lista — a lista não leva card.
const montarM4Card = (idioma) => `${textosDo(idioma).m4_antes}\n\n${linkAvaliacao(idioma)}`;
const montarM4Pergunta = (idioma) => {
  const t = textosDo(idioma);
  return `${t.m4_depois}\n${listaOpcoes(t.opcoes_m4)}`;
};

const montarM5 = (idioma) => {
  const t = textosDo(idioma);
  return comLink(t.m5_antes, idioma, t.m5_depois);
};

const montarM6 = (idioma) => {
  const t = textosDo(idioma);
  return comLink(t.m6_antes, idioma, t.m6_depois);
};

const montarM9 = (etapa, idioma) => {
  const cabeca = etapa === ETAPA.IDIOMA ? TEXTOS.m9_idioma : textosDo(idioma).m9;
  return `${cabeca}\n\n${listaOpcoes(opcoesDaEtapa(etapa, idioma))}`;
};

// Lista de opções clicável (chave "Opções clicáveis" na aba Chatbot). Só muda
// o FORMATO: o texto segue com as opções numeradas, e o toque na lista chega
// como o rótulo curto da opção — que o bot reconhece em qualquer idioma.
const listaDaEtapa = (etapa, idioma) => {
  const t = textosDo(idioma);
  if (etapa === ETAPA.IDIOMA) return { ...TEXTOS.lista_idioma, itens: TEXTOS.opcoes_idioma };
  if (etapa === ETAPA.PERFIL) return { ...t.lista, itens: t.lista_perfil };
  if (etapa === ETAPA.DUVIDAS) return { ...t.lista_duvidas_rotulos, itens: t.lista_duvidas };
  if (etapa === ETAPA.LEMBRETE) return { ...t.lista, itens: t.opcoes_m4 };
  return null;
};

const montarCard = (idioma) => {
  const t = textosDo(idioma);
  return { url: linkAvaliacao(idioma), titulo: t.card_titulo, descricao: t.card_descricao, imagem: CARD_IMAGEM };
};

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
// Serve para COMPARAR números (testador, CEO) — nunca para decidir o idioma.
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
//   envio:  { enviar({ telefone, nome, texto, card, opcoes }) → { enviado, motivo, formato } }
// ════════════════════════════════════════════════════════════════
class VirouLead extends Error {
  constructor(formSubmissionId) {
    super('virou_lead');
    this.formSubmissionId = formSubmissionId || null;
  }
}

// Mídia sem legenda (áudio, foto, vídeo, documento): o bot não entende. Numa
// pergunta conta como resposta fora das opções; fora dela recebe o M6 (uma
// vez). Figurinha, reação e afins não são resposta — o bot ignora em silêncio.
const MIDIA_SEM_TEXTO = new Set(['audio', 'image', 'video', 'document']);
// Outra mensagem da mesma pessoa está sendo tratada (trava): espera e tenta de
// novo, senão a 2ª mensagem de uma rajada ("Oi" + "sou pai") se perderia. Curto
// de propósito: o zapi-inbox espera no máximo 15 s pela resposta do motor.
const ESPERAS_OCUPADA_MS = [1500, 3000, 4500];
const ACOES_REPETIR = new Set(['ocupada', 'duplicada', 'erro_entrada']);
// Fins de conversa que ainda aceitam uma resposta tardia (até 30 dias).
const FINS_REABRIVEIS = new Set(['sem_resposta_final', 'agora_nao', 'sem_resposta']);

const temTexto = (texto) => String(texto || '').trim().length > 0;
const contatoSaiu = (contato) => contato?.optin === false || Boolean(contato?.optout_at);
const esperarPadrao = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const VERSAO_CONVERSA = 2;

// Conversa gravada pela versão anterior (sem `versao`): os campos de então
// viram os de agora — o último card é o do lembrete mais recente, quem já
// recebeu o M5 ou disse "agora não" não recebe lembrete de novo.
const normalizarLegado = (v) => {
  if (v.versao) return v;
  const lembretes = v.lembrete2_em ? 2 : v.lembrete1_em ? 1 : 0;
  const fimSemLembrete = v.motivo_fim === 'agora_nao' || v.motivo_fim === 'sem_resposta_final';
  return {
    ...v,
    versao: 1,
    lembretes: Number.isFinite(Number(v.lembretes)) && v.lembretes != null ? Number(v.lembretes) : lembretes,
    ultimo_card_em: v.ultimo_card_em || v.lembrete2_em || v.lembrete1_em || v.card_em || null,
    sem_lembretes: Boolean(v.sem_lembretes) || lembretes >= 2 || fimSemLembrete,
  };
};

// Conversa de antes de 18/12 (sem `proximo`): o card esperava o M4 e o M4 esperava o M5.
const proximoLegado = (v) => {
  if (v.etapa === ETAPA.CARD) return 'm4';
  if (v.etapa === ETAPA.LEMBRETE) return 'm5';
  return 'fim';
};

function criarBot({
  repo, envio, registrarEvento, log = () => {}, agora = () => Date.now(), env = {}, esperar = esperarPadrao,
}) {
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

  const acelerado = (ctx) => ctx.teste && ctx.cfg?.teste_acelerado !== false;
  const prazo = (ctx, nome) => (acelerado(ctx) ? PRAZOS_TESTE_MS : PRAZOS_MS)[nome];

  const evento = (ctx, tipo, detalhe = {}) =>
    registrarEvento(ctx.exec.id, ctx.bot.id, null, tipo, { programa: PROGRAMA, ...detalhe });

  // Reabrindo uma conversa encerrada: o fim só some quando ela salva de novo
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
  const enviar = async (ctx, rotulo, texto, { card = null, lista = null, detalhe = {} } = {}) => {
    if (!ctx.teste) {
      const lead = await repo.buscarLead(ctx.telefone);
      if (lead) throw new VirouLead(lead.formSubmissionId);
    }
    const opcoes = lista && ctx.cfg?.opcoes_clicaveis === true ? lista : null;
    const r = await envio.enviar({ telefone: ctx.telefone, nome: ctx.contato?.nome || null, texto, card, opcoes });
    if (!r || r.enviado !== true) throw new Error(`envio_falhou:${r?.motivo || 'desconhecido'}`);
    ctx.v.ultimo_envio_at = iso();
    if (card) {
      ctx.v.ultimo_card_em = ctx.v.ultimo_envio_at;
      ctx.v.card_em = ctx.v.card_em || ctx.v.ultimo_envio_at;
    }
    const registro = { mensagem: rotulo, idioma: ctx.v.idioma || null, ...detalhe };
    // 'lista' = saiu clicável; 'texto' = a Z-API recusou e saiu numerado.
    if (opcoes) registro.formato = r.formato || 'desconhecido';
    await evento(ctx, 'mensagem_enviada', registro);
  };

  // Tag é melhor esforço: a conversa já seguiu, falhar aqui não a reabre.
  const marcarTag = async (ctx, tag) => {
    try {
      await repo.adicionarTag(ctx.contato, tag);
    } catch (e) {
      log('WARN', 'chatbot_tag_falhou', { execucao: ctx.exec.id, tag, error: e.message });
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

  // Lembretes: o M4 sai 24h depois do ÚLTIMO card e o M5 3 dias depois do M4
  // (que também leva card). Depois do M5 ou do "agora não", não há mais lembrete.
  const proximoLembrete = (ctx) => {
    if (ctx.v.sem_lembretes || !ctx.v.ultimo_card_em) return null;
    const enviados = Number(ctx.v.lembretes) || 0;
    if (enviados >= 2) return null;
    const bruto = Date.parse(ctx.v.ultimo_card_em) + prazo(ctx, enviados === 0 ? 'lembrete1' : 'lembrete2');
    return { qual: enviados === 0 ? 'm4' : 'm5', em: acelerado(ctx) ? bruto : ajustarJanela(bruto) };
  };

  // Marca a etapa e o próximo passo do tick: o lembrete devido (se já houve
  // card) ou o fim silencioso depois de 48h sem resposta. `vence_em` é o prazo
  // de verdade — o adiamento de "bot desligado" mexe só em retomar_em.
  const agendar = (ctx, etapa) => {
    ctx.v.etapa = etapa;
    const lembrete = proximoLembrete(ctx);
    ctx.v.proximo = lembrete ? lembrete.qual : 'fim';
    ctx.v.vence_em = lembrete ? new Date(lembrete.em).toISOString() : iso(prazo(ctx, 'resposta'));
    const status = etapa === ETAPA.CARD ? 'ativa' : 'aguardando_resposta';
    return salvar(ctx, { status, retomar_em: ctx.v.vence_em });
  };

  // O descadastro vale mesmo que a confirmação (M10) não saia: grava ANTES.
  // Se nem o opt-out gravar, a conversa do bot fecha do mesmo jeito (nenhum
  // lembrete sai) e o pendente fica marcado para a equipe ver. Sem idioma
  // escolhido (número de fora no M1), confirma no idioma da palavra usada
  // ("SAIR" → português), da mensagem, ou em inglês.
  const sair = async (ctx, texto) => {
    if (!ctx.v.idioma) ctx.v.idioma = idiomaDoSair(texto) || detectarIdioma(texto) || 'en';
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
    return 'sair';
  };

  const enviarM2 = async (ctx, aposM1) => {
    await enviar(ctx, 'M2', montarM2(ctx.v.idioma, aposM1), { lista: listaDaEtapa(ETAPA.PERFIL, ctx.v.idioma) });
    await agendar(ctx, ETAPA.PERFIL);
    return 'm2';
  };

  const enviarM3 = async (ctx) => {
    const idioma = ctx.v.idioma;
    await enviar(ctx, 'M3', montarM3(idioma, ctx.v.perfil), { card: montarCard(idioma) });
    await agendar(ctx, ETAPA.CARD);
    return 'm3';
  };

  // Coach/instituição: o caminho é o e-mail do fundador — sem card, sem
  // lembretes, a conversa do bot termina aqui.
  const enviarCoach = async (ctx) => {
    await enviar(ctx, 'M3_coach', montarCoach(ctx.v.idioma));
    await encerrar(ctx, 'concluida', 'coach', 'concluiu');
    await marcarTag(ctx, 'coach');
    return 'coach';
  };

  const enviarMenu = async (ctx) => {
    await enviar(ctx, 'M8', montarM8(ctx.v.idioma), { lista: listaDaEtapa(ETAPA.DUVIDAS, ctx.v.idioma) });
    ctx.v.duvidas_em = ctx.v.duvidas_em || iso();
    await agendar(ctx, ETAPA.DUVIDAS);
    return 'm8';
  };

  const enviarResposta = async (ctx, tema) => {
    const idioma = ctx.v.idioma;
    await enviar(ctx, `M8_${DUVIDAS.indexOf(tema) + 1}`, montarRespostaDuvida(idioma, tema), {
      card: montarCard(idioma),
      detalhe: { tema },
    });
    ctx.v.duvidas_em = ctx.v.duvidas_em || iso();
    ctx.v.duvidas_vistas = [...new Set([...(ctx.v.duvidas_vistas || []), tema])];
    await agendar(ctx, ETAPA.CARD);
    return 'm8_resposta';
  };

  // M6: o canal é automático e o atendimento individual é a Reunião
  // Estratégica. Ninguém da equipe é chamado (decisão do CEO, 17/12).
  const enviarM6 = async (ctx, motivo) => {
    await enviar(ctx, 'M6', montarM6(ctx.v.idioma), { card: montarCard(ctx.v.idioma), detalhe: { motivo } });
    if (motivo === 'pediu_atendimento') ctx.v.pediu_atendimento_em = ctx.v.pediu_atendimento_em || iso();
    ctx.v.ultimo_m6_motivo = motivo;
  };

  // Pedido de atendente: o M6 sai uma vez; repetir o pedido no mesmo dia não
  // gera outro M6 igual (a resposta seria a mesma).
  const pedidoDeAtendente = async (ctx) => {
    const ultimo = Date.parse(ctx.v.pediu_atendimento_em || '') || 0;
    if (ultimo && agora() - ultimo < DIA) {
      await salvar(ctx);
      return 'pedido_repetido';
    }
    await enviarM6(ctx, 'pediu_atendimento');
    ctx.v.pediu_atendimento_em = iso();
    await agendar(ctx, ETAPA.CARD);
    return 'm6';
  };

  const agoraNao = async (ctx) => {
    await enviar(ctx, 'M7', textosDo(ctx.v.idioma).m7);
    ctx.v.sem_lembretes = true;
    await encerrar(ctx, 'concluida', 'agora_nao', 'concluiu');
    await marcarTag(ctx, 'nutricao');
    return 'm7';
  };

  // Fora das opções: 1ª vez o M9 (repete as opções); 2ª vez o M8 (dúvidas);
  // 3ª vez o M6 e a conversa encerra. Sem idioma escolhido não há M8/M6 no
  // idioma certo: se a resposta deixa o idioma claro, segue nele; senão repete
  // o M1 e, na 3ª, encerra em silêncio.
  const respostaInvalida = async (ctx, texto) => {
    const ultimoEnvio = Date.parse(ctx.v.ultimo_envio_at || '') || 0;
    if (agora() - ultimoEnvio < RAJADA_MS) {
      await salvar(ctx); // só libera a trava
      return 'rajada_ignorada';
    }
    ctx.v.invalidas = (Number(ctx.v.invalidas) || 0) + 1;
    await evento(ctx, 'resposta_recebida', { etapa: ctx.v.etapa, valida: false, tentativa: ctx.v.invalidas });

    if (ctx.v.etapa === ETAPA.IDIOMA) {
      const idioma = detectarIdioma(texto);
      if (idioma) {
        ctx.v.idioma = idioma;
        ctx.v.idioma_origem = 'detectado';
        ctx.v.invalidas = 0;
        return enviarM2(ctx, true);
      }
      if (ctx.v.invalidas >= MAX_INVALIDAS) {
        await encerrar(ctx, 'concluida', 'fora_das_opcoes', 'concluiu');
        return 'fora_das_opcoes';
      }
    } else if (ctx.v.invalidas >= MAX_INVALIDAS) {
      await enviarM6(ctx, 'fora_das_opcoes');
      await encerrar(ctx, 'concluida', 'fora_das_opcoes', 'concluiu');
      return 'm6_fim';
    } else if (ctx.v.invalidas >= INVALIDAS_PARA_DUVIDAS && ctx.v.etapa !== ETAPA.DUVIDAS) {
      return enviarMenu(ctx);
    }
    await enviar(ctx, 'M9', montarM9(ctx.v.etapa, ctx.v.idioma), { lista: listaDaEtapa(ctx.v.etapa, ctx.v.idioma) });
    await salvar(ctx, { status: 'aguardando_resposta' });
    return 'm9';
  };

  // Sem pergunta pendente (depois de um card): número ou dúvida abre o M8;
  // tema reconhecido ("quanto custa?") vai direto à resposta; o resto fica sem
  // resposta ("ok, obrigado" não pede nada).
  const depoisDoCard = async (ctx, texto) => {
    if (ehToqueAgoraNao(texto) && (Number(ctx.v.lembretes) || 0) >= 1) return agoraNao(ctx);
    const n = numeroPuro(texto);
    if (n !== null) {
      // Quem já viu o menu e digita outro número quer aquela resposta.
      if (n > 1 && n <= DUVIDAS.length && ctx.v.duvidas_em) return enviarResposta(ctx, DUVIDAS[n - 1]);
      return enviarMenu(ctx);
    }
    const tema = temaDaDuvida(texto);
    if (tema) return enviarResposta(ctx, tema);
    if (pareceDuvida(texto)) return enviarMenu(ctx);
    await salvar(ctx);
    return 'ignorada';
  };

  // Áudio/foto/vídeo/documento sem legenda e figurinha/reação.
  const semTextoNaConversa = async (ctx, tipo, texto) => {
    if (!MIDIA_SEM_TEXTO.has(tipo)) {
      await salvar(ctx);
      return 'sem_texto_ignorada';
    }
    if (ETAPAS_COM_PERGUNTA.has(ctx.v.etapa)) return respostaInvalida(ctx, texto);
    if (ctx.v.midia_respondida) {
      await salvar(ctx);
      return 'midia_ignorada';
    }
    ctx.v.midia_respondida = true;
    await enviarM6(ctx, 'midia');
    await agendar(ctx, ETAPA.CARD);
    return 'm6';
  };

  // Primeira mensagem de alguém elegível.
  const iniciar = async (ctx, texto) => {
    const link = entradaDoLink(texto);
    ctx.v.origem = link ? link.origem : detectarOrigem(texto);
    ctx.v.primeira_mensagem = String(texto || '').slice(0, 200);
    const idioma = idiomaDeEntrada(texto, ctx.telefone);
    if (ehSair(texto)) {
      ctx.v.idioma = idioma;
      return sair(ctx, texto);
    }
    if (!idioma) {
      await enviar(ctx, 'M1', montarM1(), { lista: listaDaEtapa(ETAPA.IDIOMA, null) });
      await agendar(ctx, ETAPA.IDIOMA);
      return 'm1';
    }
    ctx.v.idioma = idioma;
    ctx.v.idioma_origem = link ? 'link' : 'ddi';
    if (ehPedidoHumano(texto)) return pedidoDeAtendente(ctx);
    return enviarM2(ctx, false);
  };

  // A pergunta do perfil da versão anterior tinha 3 opções, e o 3 era "Quero
  // saber mais": nessas conversas o 3 abre as dúvidas (nunca o caminho de coach).
  const escolhaNaEtapa = (ctx, pergunta, texto) => {
    if (pergunta === 'perfil' && ctx.v.versao === 1) {
      const n = numeroPuro(texto);
      if (n === 3) return 'duvida';
      if (n === 4) return null;
    }
    return interpretarResposta(pergunta, texto);
  };

  // Resposta dentro de uma conversa em andamento (execução já travada).
  const responder = async (ctx, texto, tipo) => {
    // Execução sem etapa = a primeira mensagem não chegou a sair (queda no
    // meio ou falha de envio): começa de novo, como entrada.
    if (!ctx.v.etapa) return iniciar(ctx, texto);
    if (!temTexto(texto)) return semTextoNaConversa(ctx, tipo, texto);
    if (ehSair(texto)) return sair(ctx, texto);
    if (ehPedidoHumano(texto)) {
      if (!ctx.v.idioma) return respostaInvalida(ctx, texto);
      return pedidoDeAtendente(ctx);
    }

    const etapa = ctx.v.etapa;
    const pergunta = PERGUNTA_DA_ETAPA[etapa];
    if (!pergunta) return depoisDoCard(ctx, texto);
    const escolha = escolhaNaEtapa(ctx, pergunta, texto);
    if (!escolha) {
      // Quem já recebeu o link e só agradece ("ok", "obrigado") não precisa
      // de outra pergunta: fica em silêncio, sem contar como resposta errada.
      if (ctx.v.ultimo_card_em && ehCortesia(texto)) {
        await salvar(ctx);
        return 'cortesia_ignorada';
      }
      // Pergunta de um tema conhecido no lugar da resposta ("quanto custa?"
      // depois do "Quem está falando?" ou do lembrete): vai direto à resposta.
      const tema = ctx.v.idioma && etapa !== ETAPA.IDIOMA ? temaDaDuvida(texto) : null;
      if (tema) return enviarResposta(ctx, tema);
      return respostaInvalida(ctx, texto);
    }

    ctx.v.invalidas = 0;
    await evento(ctx, 'botao_clicado', { etapa, opcao: escolha });

    if (etapa === ETAPA.IDIOMA) {
      ctx.v.idioma = escolha;
      ctx.v.idioma_origem = 'escolhido';
      return enviarM2(ctx, true);
    }
    if (etapa === ETAPA.PERFIL) {
      ctx.v.perfil = escolha;
      if (escolha === 'coach') return enviarCoach(ctx);
      if (escolha === 'duvida') return enviarMenu(ctx);
      return enviarM3(ctx);
    }
    if (etapa === ETAPA.DUVIDAS) return enviarResposta(ctx, escolha);
    // Lembrete de 24h (M4): 1 = dúvida → M8; 2 = agora não → M7 + nutrição.
    if (escolha === 'duvida') return enviarMenu(ctx);
    return agoraNao(ctx);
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

  // Conversa encerrada que ainda aceita uma resposta: terminou SEM a pessoa
  // decidir (lembrete final, "agora não" ou abandono) e há menos de 30 dias.
  // Virou lead, saiu, coach, fora das opções ou a equipe assumiu = o bot não volta.
  const reabrivel = (exec) => {
    const v = exec?.variaveis || {};
    if (v.handoff_em) return false;
    if (v.motivo_fim === 'sair') return true;
    if (!FINS_REABRIVEIS.has(v.motivo_fim)) return false;
    const fim = Date.parse(exec.concluida_em || '') || 0;
    return agora() - fim <= JANELA_RESPOSTA_TARDIA_MS;
  };

  const reabrir = (ctx) => {
    ctx.reabrindo = true;
    ctx.v.retomada_em = iso();
    ctx.v.invalidas = 0;
  };

  // Mensagem de quem já passou pelo bot e a conversa terminou (reabrível).
  // Regra do quadro: resposta depois do fim → M8; pedido de atendente → M6.
  const posFim = async (ctx, texto, tipo) => {
    const motivo = ctx.v.motivo_fim;
    if (motivo === 'sair') return depoisDoSair(ctx, texto, tipo);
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
    const midia = !temTexto(texto) && MIDIA_SEM_TEXTO.has(tipo);
    if (!temTexto(texto) && !midia) {
      await salvar(ctx);
      return 'sem_texto_ignorada';
    }
    if (ehSair(texto)) return sair(ctx, texto);

    // Abandonou uma pergunta e voltou com uma resposta válida: retoma de onde parou.
    const pergunta = PERGUNTA_DA_ETAPA[ctx.v.etapa];
    if (motivo === 'sem_resposta' && pergunta && !midia && !ehPedidoHumano(texto) && escolhaNaEtapa(ctx, pergunta, texto)) {
      reabrir(ctx);
      await evento(ctx, 'resposta_recebida', { etapa: ctx.v.etapa, retomada: true });
      return responder(ctx, texto, tipo);
    }
    // Toque em "Agora não" na lista do lembrete depois do fim: depois do M7
    // (já disse "agora não") fica em silêncio; depois do M5 recebe o M7 e
    // entra na nutrição, como se tivesse tocado a tempo.
    if (ehToqueAgoraNao(texto) && (motivo === 'agora_nao' || motivo === 'sem_resposta_final')) {
      if (motivo === 'agora_nao') {
        await salvar(ctx);
        return 'agora_nao_repetido';
      }
      await enviar(ctx, 'M7', textosDo(ctx.v.idioma).m7);
      ctx.v.motivo_fim = 'agora_nao';
      ctx.v.sem_lembretes = true;
      await salvar(ctx);
      await evento(ctx, 'botao_clicado', { etapa: ctx.v.etapa, opcao: 'agora_nao', tardio: true });
      await marcarTag(ctx, 'nutricao');
      return 'm7';
    }
    if (!midia && ehCortesia(texto)) {
      await salvar(ctx);
      return 'cortesia_ignorada';
    }

    reabrir(ctx);
    // Parou antes de escolher o idioma: sem idioma não há M8 — segue no idioma
    // que a mensagem deixar claro ou repete a pergunta do idioma.
    if (!ctx.v.idioma) {
      const idioma = midia ? null : detectarIdioma(texto);
      if (!idioma) {
        await enviar(ctx, 'M1', montarM1(), { lista: listaDaEtapa(ETAPA.IDIOMA, null) });
        await agendar(ctx, ETAPA.IDIOMA);
        return 'm1';
      }
      ctx.v.idioma = idioma;
      ctx.v.idioma_origem = 'detectado';
      return enviarM2(ctx, false);
    }
    if (ehPedidoHumano(texto)) return pedidoDeAtendente(ctx);
    if (midia) {
      await enviarM6(ctx, 'midia');
      await agendar(ctx, ETAPA.CARD);
      return 'm6';
    }
    const tema = temaDaDuvida(texto);
    if (tema) return enviarResposta(ctx, tema);
    return enviarMenu(ctx);
  };

  // O M10 diz "quando quiser retomar a conversa, é só escrever por aqui":
  // uma mensagem de verdade depois do SAIR retoma, sem lembretes (a pessoa já
  // pediu para não receber mensagens por conta própria do bot). "Ok",
  // "obrigado", figurinha ou outro SAIR mantêm o descadastro.
  const depoisDoSair = async (ctx, texto, tipo) => {
    if (!temTexto(texto) || ehSair(texto) || ehCortesia(texto)) {
      await salvar(ctx);
      return 'optout_mantido';
    }
    if (!ctx.teste) {
      const lead = await repo.buscarLead(ctx.telefone);
      if (lead) throw new VirouLead(lead.formSubmissionId);
    }
    // A equipe já falou com a pessoa depois do SAIR: a conversa é dela; o
    // descadastro do bot fica como está.
    if (await equipeAssumiu(ctx)) {
      await salvar(ctx);
      return 'equipe_assumiu';
    }
    await repo.limparOptout(ctx.contato.id);
    ctx.contato.optin = true;
    ctx.contato.optout_at = null;
    ctx.v.optout_em = null;
    ctx.v.optout_pendente = false;
    ctx.v.sem_lembretes = true;
    ctx.v.retomou_apos_sair_em = iso();
    ctx.v.motivo_fim = 'sem_resposta_final';
    return posFim(ctx, texto, tipo);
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
      v: { ...normalizarLegado(exec.variaveis || {}), ultimo_message_id: messageId || null },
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
    } else if (!temTexto(texto) && !MIDIA_SEM_TEXTO.has(tipo)) {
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

    const v = {
      programa: PROGRAMA, versao: VERSAO_CONVERSA, teste, invalidas: 0, lembretes: 0, ultimo_message_id: messageId || null,
    };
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
  // não", lembrete repetido): o bot para nesta conversa e o Engine registra o
  // aviso interno (falha de sistema — não é atendimento ao contato).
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

  /** Tick: lembretes (M4 e M5) e o fim silencioso. Recebe a linha de fluxo_execucoes vencida. */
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
    const ctx = { bot, cfg, teste, telefone, contato, exec, v: normalizarLegado({ ...(exec.variaveis || {}) }) };
    return executarTick(ctx);
  };

  const enviarLembrete = async (ctx, qual) => {
    // Lembrete que perdeu a hora (bot desligado, tick parado) não sai
    // atrasado — a conversa fecha em silêncio.
    const vence = Date.parse(ctx.v.vence_em || ctx.exec.retomar_em || '') || agora();
    const atraso = agora() - vence;
    if (atraso > ATRASO_MAX_MS) {
      await encerrar(ctx, 'concluida', 'atrasado', 'concluiu', { atraso_min: Math.round(atraso / MIN) });
      return 'atrasado';
    }
    // Fora das 9h–20h de Brasília: espera a próxima abertura.
    if (!acelerado(ctx) && !dentroDaJanela(agora())) {
      ctx.v.vence_em = new Date(ajustarJanela(agora())).toISOString();
      await salvar(ctx, { retomar_em: ctx.v.vence_em });
      return 'fora_da_janela';
    }
    if (await equipeAssumiu(ctx)) {
      await encerrar(ctx, 'concluida', 'equipe_assumiu', 'concluiu');
      return 'equipe_assumiu';
    }
    const idioma = ctx.v.idioma;
    const card = montarCard(idioma);
    if (qual === 'm5') {
      await enviar(ctx, 'M5', montarM5(idioma), { card });
      ctx.v.lembretes = 2;
      ctx.v.lembrete2_em = iso();
      ctx.v.sem_lembretes = true;
      await encerrar(ctx, 'concluida', 'sem_resposta_final', 'concluiu');
      return 'm5';
    }
    if (ctx.cfg?.opcoes_clicaveis === true) {
      await enviar(ctx, 'M4', montarM4Card(idioma), { card });
      // O lembrete (card) já saiu: a pergunta é melhor esforço. Uma falha
      // passageira aqui não pode encerrar a conversa nem reenviar o card —
      // a pessoa ainda pode responder livre, e o M5 sai no prazo.
      try {
        await enviar(ctx, 'M4_opcoes', montarM4Pergunta(idioma), { lista: listaDaEtapa(ETAPA.LEMBRETE, idioma) });
      } catch (e) {
        if (e instanceof VirouLead) throw e;
        log('WARN', 'chatbot_pergunta_m4_falhou', { execucao: ctx.exec.id, error: e.message });
      }
    } else {
      await enviar(ctx, 'M4', montarM4(idioma), { card });
    }
    ctx.v.lembretes = 1;
    ctx.v.lembrete1_em = iso();
    ctx.v.invalidas = 0;
    ctx.v.tentativas_envio = 0;
    await agendar(ctx, ETAPA.LEMBRETE);
    return 'm4';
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
    const proximo = ctx.v.proximo || proximoLegado(ctx.v);
    if (proximo === 'm4' || proximo === 'm5') return enviarLembrete(ctx, proximo);
    // Sem lembrete pela frente: 48h sem resposta = fim silencioso (nada sai).
    if (PERGUNTA_DA_ETAPA[etapa]) {
      await encerrar(ctx, 'abandonada', 'sem_resposta', 'abandonou', { etapa });
      return 'abandonou';
    }
    await encerrar(ctx, 'concluida', 'sem_resposta_final', 'concluiu', { etapa });
    return 'encerrada';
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

    // A pessoa voltou a escrever depois do SAIR do bot (o M10 promete a volta).
    limparOptout: (contatoId) =>
      sb(`fluxo_contatos?id=eq.${contatoId}`, { method: 'PATCH', body: { optin: true, optout_at: null } }),

    adicionarTag: async (contato, tag) => {
      const tags = [...new Set([...(Array.isArray(contato.tags) ? contato.tags : []), tag])];
      await sb(`fluxo_contatos?id=eq.${contato.id}`, { method: 'PATCH', body: { tags } });
      contato.tags = tags;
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
  entradaDoLink,
  numeroPuro,
  normalizarLegado,
  numeroEscolhido,
  temaDaDuvida,
  detectarIdioma,
  detectarOrigem,
  idiomaDeEntrada,
  ehNumeroBrasil,
  ehSair,
  ehPedidoHumano,
  pareceDuvida,
  ehCortesia,
  ajustarJanela,
  gateLiberado,
  ehTestador,
  normalizarConfig,
  linkAvaliacao,
  listaDaEtapa,
  montarM1,
  montarM2,
  montarM3,
  montarCoach,
  montarM4,
  montarM5,
  montarM6,
  montarM8,
  montarRespostaDuvida,
  montarM9,
  TEXTOS,
  ETAPA,
  DUVIDAS,
  PROGRAMA,
  GATILHO_BOT,
  CONFIG_CHAVE,
  PERFIS,
};
