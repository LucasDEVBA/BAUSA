/**
 * Confirmação de presença da Reunião Estratégica (WhatsApp).
 *
 * Desenho do CEO no quadro do chatbot (elementos e34–e61, 18/12):
 *   • véspera (24h antes): "Confirme a sua presença: 1 Confirmo / 2 Preciso remarcar"
 *   • 1 → "Presença confirmada" (+ vídeo institucional)
 *   • 2 → pergunta de certeza (decisão do CEO, 19/12) → 2 de novo → link da
 *     agenda, o horário é liberado e o CEO recebe "Reunião remarcada"; sem
 *     novo agendamento em 48h, a família entra no Follow-up 1
 *   • 3h antes, só para quem não respondeu: 2º pedido
 *   • 1h antes, para toda reunião mantida: link da reunião
 *   • 1h antes, se a confirmação foi pedida e não veio: "Reunião sem confirmação" ao CEO
 *   • quem agenda com menos de 24h recebe só o aviso de 1h
 *   • envios a qualquer hora (24/7, decisão do CEO de 19/12)
 *
 * DUAS travas próprias, as duas nascem DESLIGADAS e a leitura é fail-closed:
 *   1. a linha em `fluxos` com gatilho 'confirmacao_presenca' precisa de `ativo`;
 *   2. `configuracoes_sistema.confirmacao_presenca.modo`: desligado | teste | global.
 *      Em 'teste' só reuniões cujo telefone está em `testadores`.
 * Independe do `fluxos_escopo` e do chatbot de boas-vindas. A trava é conferida
 * de novo antes de CADA mensagem (desligar no meio para tudo na hora).
 *
 * Fonte da verdade = o deal: etapa `reuniao_marcada`, `reuniao_data` futura.
 * A execução vale para UMA reunião = evento do Calendar + horário
 * (`<evento>@<início>`, ou `inicio:<início>` sem id): remarcou pelo Calendar ou
 * pelo Engine, ou o mesmo evento foi arrastado para outro horário → a execução
 * antiga encerra calada e a reunião nova ganha a sua. O status gravado no deal
 * (`reuniao_confirmacao_evento`) usa a mesma chave.
 *
 * As dependências entram por parâmetro: o guard de CI
 * (tests/confirmacao-presenca-invariants.test.js) roda conversas inteiras com
 * banco em memória e relógio controlado.
 */

'use strict';

const crypto = require('crypto');

const TEXTOS = require('./confirmacao-presenca-textos.json');

const PROGRAMA = 'confirmacao_presenca';
const GATILHO = 'confirmacao_presenca';
const CONFIG_CHAVE = 'confirmacao_presenca';
const IDIOMAS = ['pt', 'en', 'es'];
const FUSO = 'America/Sao_Paulo';
const ETAPA_DEAL_COM_REUNIAO = 'reuniao_marcada';

const MIN = 60_000;
const HORA = 60 * MIN;

const ANTES_CONFIRMACAO_MS = 24 * HORA;
const ANTES_SEGUNDO_MS = 3 * HORA;
const ANTES_UMA_HORA_MS = HORA;
const ANTECEDENCIA_MINIMA_MS = 24 * HORA; // agendou com menos que isso → só o aviso de 1h
const JANELA_MATERIALIZAR_MS = 26 * HORA;
// Modo teste acelerado: a confirmação sai assim que a reunião de amanhã é vista
// (sem esperar as 24h exatas) e o Follow-up 1 da remarcação sai em 10 min.
const JANELA_MATERIALIZAR_TESTE_MS = 48 * HORA;
const FOLLOWUP_APOS_REMARCAR_MS = 48 * HORA;
const FOLLOWUP_APOS_REMARCAR_TESTE_MS = 10 * MIN;
// Trava desligada por mais que isso depois da hora do Follow-up: ele não sai mais
// (religar semanas depois mandaria "você não agendou" fora de contexto).
const PRAZO_FOLLOWUP_MS = 24 * HORA;

// Maior que o pior passo (dois envios de 60s + liberar a agenda de 30s): o lock
// nunca vence no meio do trabalho. Gravar ainda confere que o lock é nosso.
const LOCK_MS = 5 * MIN;
const RETRY_ENVIO_MS = 5 * MIN; // o tick roda a cada 5 min
const RETRY_FOLLOWUP_MS = 30 * MIN;
const MAX_TENTATIVAS = 6;
const ADIAMENTO_DESLIGADO_MS = 15 * MIN;
const CACHE_TTL_MS = 60_000;
const MAX_DEALS_POR_TICK = 100;
const MAX_PALAVRAS_RESPOSTA = 12;
const ESPERAS_OCUPADA_MS = [1500, 3000, 5000];
const MAX_IDS_LEMBRADOS = 10;
const TELEFONE_MIN = 10;
const TELEFONE_MAX = 15; // E.164

const SITE = 'https://bolsaatletausa.com';
const AGENDA_FIXA = `${SITE}/agendar`;
// Mesmo avatar do card de agenda do send-whatsapp (CALENDAR_LINK_IMAGE).
const CARD_AGENDA_IMAGEM =
  'https://lh3.googleusercontent.com/a-/ALV-UjXKwLrleoe7peDm_g3u_88uIfrh08RcWDpvv2VkH7XIkjMFKWko=s256';

const ETAPA = Object.freeze({
  AGENDADA: 'agendada', // nada perguntado ainda
  AGUARDANDO: 'aguardando', // confirmação (ou 2º pedido) enviada, esperando 1/2
  CERTEZA: 'certeza', // respondeu 2, perguntamos se quer mesmo remarcar
  CONFIRMADA: 'confirmada',
  REMARCADA: 'remarcada',
});
const PASSO = Object.freeze({
  CONFIRMACAO: 'confirmacao',
  SEGUNDO: 'segundo',
  UMA_HORA: 'uma_hora',
  FIM: 'fim',
  FOLLOWUP: 'followup',
});
const STATUS_DEAL = Object.freeze({
  PENDENTE: 'pendente',
  CONFIRMADA: 'confirmada',
  REMARCADA: 'remarcada',
  SEM_RESPOSTA: 'sem_resposta',
});
const ETAPAS_RESPONDIVEIS = new Set([ETAPA.AGUARDANDO, ETAPA.CERTEZA, ETAPA.CONFIRMADA]);

// fluxo_eventos.tipo tem CHECK (migration 20260813014726): cada ação da
// confirmação vira um tipo aceito e a ação vai em `detalhe.acao`. Tipo fora da
// lista = o INSERT falha e o registrarEvento só loga (a trilha some calada).
const TIPO_DO_EVENTO = Object.freeze({
  entrou: 'entrou',
  mensagem_enviada: 'mensagem_enviada',
  envio_incerto: 'mensagem_enviada', // pode ter saído: conta como enviada (detalhe.incerto)
  envio_falhou: 'erro',
  aviso_ceo: 'bloco_executado',
  horario_liberado: 'bloco_executado',
  passo_pulado: 'bloco_executado',
  respondeu: 'resposta_recebida',
  resposta_nao_entendida: 'resposta_recebida',
  concluiu: 'concluiu',
});

// ─── Texto ───────────────────────────────────────────────────────
const KEYCAP = /([1-9])️?⃣/g;
const semAcento = (s) =>
  String(s || '')
    .replace(KEYCAP, '$1')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');
const palavras = (s) => semAcento(s).replace(/[^a-z0-9]+/g, ' ').trim();
const contemFrase = (texto, frase) => {
  const alvo = palavras(frase);
  return Boolean(alvo) && ` ${palavras(texto)} `.includes(` ${alvo} `);
};
const contemAlguma = (texto, frases) => frases.some((f) => contemFrase(texto, f));
const digitos = (v) => String(v || '').replace(/\D/g, '');

// Número no começo: "1", "1.", "2)", "2️⃣", "opção 2". "12h" não é a opção 1.
const NUMERO_INICIAL = /^(?:op(?:cao|tion|cion)\s*)?([1-9])(?![0-9])/;
const numeroEscolhido = (texto) => {
  const m = semAcento(texto).trim().match(NUMERO_INICIAL);
  return m ? Number(m[1]) : null;
};
const restoDoNumero = (texto) => palavras(semAcento(texto).trim().replace(NUMERO_INICIAL, ''));

const curtaDemais = (texto) => palavras(texto).split(' ').filter(Boolean).length > MAX_PALAVRAS_RESPOSTA;

// ─── Leitura da resposta ─────────────────────────────────────────
// Regra de ouro: na dúvida NÃO é resposta (null) e a mensagem fica para a
// equipe na caixa do WhatsApp. Errar para "2" na pergunta de CERTEZA apaga a
// reunião da agenda do CEO; errar para "1" confirma quem disse que não vai.
// Por isso o "1" e o "2 da certeza" exigem frase curta feita SÓ de palavras do
// próprio sentido (vocabulário fechado) e sem negação. O "2" da véspera é mais
// solto: ele só leva à pergunta de certeza, nunca libera o horário.
const lista = (s) => new Set(s.trim().split(/\s+/));
const tokens = (s) => palavras(s).split(' ').filter(Boolean);
const algumEm = (toks, conjunto) => toks.some((t) => conjunto.has(t));
const todosEm = (toks, ...conjuntos) => toks.every((t) => conjuntos.some((c) => c.has(t)));

// Cumprimento e agradecimento não mudam o sentido: saem antes de ler.
const CORTESIA = lista(`
  bom boa bons boas dia tarde noite dias tardes noites buenos buenas ola oi opa hello hi hey hola
  obrigado obrigada obrigadao obg grato grata gratidao thanks thank thx gracias muchas muito muita
  abraco abracos abs att atenciosamente please favor por`);
// "no" nega em inglês e espanhol; em português é "em + o" ("estaremos no horário").
const NEGACAO = lista('nao not nunca never nem jamais dont cant wont isnt t');
const negacoesDo = (idioma) => (idioma === 'pt' ? NEGACAO : new Set([...NEGACAO, 'no']));

// "1" = confirma a presença.
const CONFIRMA_CHAVE = lista(`
  sim ok okay okey confirmo confirmado confirmada confirmados confirmadas confirmamos estarei estaremos
  presente presentes combinado certo perfeito perfeita fechado beleza blz claro certeza
  yes yep yeah sure confirm confirmed there perfect absolutely definitely course
  si estare asistencia asistiremos asistire acuerdo supuesto perfecto`);
const CONFIRMA_LIGA = lista(`
  a o as os e y and the minha nossa mi nuestra mis nuestras la lo el alli ahi aqui esta tudo
  vou vamos vai sera com pode i we will be see you de of que presenca reuniao meeting reunion
  horario dia hora no ai hoje amanha manana tomorrow`);
// "1" na pergunta de certeza: manter.
const MANTER_CHAVE = lista('manter mantem mantenha mantemos mantenho mantener mantengo mantenemos keep');
const MANTER_LIGA = lista('vou vamos quero pode a o reuniao reunion meeting the it i we will la el mesmo horario sim yes si please');
// Presença sem o "confirmo" (ambíguo na certeza: "sim, confirmo" pode ser confirmar a remarcação).
const PRESENCA_CHAVE = lista('estarei estaremos estare presente presentes there asistire asistiremos');
const PRESENCA_LIGA = lista('sim yes si we i will be vou vamos estar la alli ahi a na no reuniao meeting reunion com certeza sure');
const REMARCAR_CHAVE = lista('remarcar reagendar desmarcar cancelar remarco reagendo reschedule cancel reprogramar reprogramo cambiar mudar trocar');

// Frases exatas (depois de tirar a cortesia).
const exatas = (...frases) => new Set(frases.map((f) => palavras(f)));
const CONFIRMA_EXATAS = exatas('pode confirmar', 'sim pode confirmar', 'pode marcar', 'de acordo', 'por supuesto');
const CERTEZA_REMARCA_EXATAS = exatas(
  'sim', 'yes', 'si', 'yep', 'yeah', 'quero', 'sim quero', 'quero sim', 'sim preciso', 'preciso',
  'sim quero remarcar', 'quero remarcar', 'sim preciso remarcar', 'preciso remarcar', 'sim pode remarcar',
  'pode remarcar', 'remarcar', 'sim remarcar', 'reagendar', 'quero reagendar', 'sim quero reagendar', 'pode reagendar',
  'yes i want to reschedule', 'i want to reschedule', 'yes i do', 'yes reschedule', 'reschedule', 'i need to reschedule',
  'yes i need to reschedule', 'si quiero reprogramar', 'quiero reprogramar', 'si quiero', 'reprogramar',
  'si necesito reprogramar', 'necesito reprogramar', 'si reprogramar',
);
// Negação EXPLÍCITA do remarcar: vale como 1 nas duas perguntas.
const NEGADAS = [
  'nao quero remarcar', 'nao preciso remarcar', 'nao vou remarcar', 'nao precisa remarcar', 'nao quero reagendar',
  'nao vou faltar', 'nao vamos faltar', 'sem falta',
  'dont want to reschedule', 'don t want to reschedule', 'do not want to reschedule', 'no need to reschedule',
  'no quiero reprogramar', 'no necesito reprogramar', 'no vamos a faltar', 'no voy a faltar',
].map((f) => palavras(f));
// "2" da VÉSPERA (só leva à pergunta de certeza): leitura solta.
const REMARCAR_FRASES = [
  'remarcar', 'reagendar', 'desmarcar', 'cancelar', 'preciso remarcar', 'quero remarcar',
  'nao posso', 'nao vou', 'nao consigo', 'nao poderei', 'nao poderemos', 'nao vamos', 'nao vai dar', 'nao da',
  'nao estarei', 'nao estaremos', 'nao confirmo', 'outro horario', 'outro dia', 'mudar o horario', 'trocar o horario',
  'mudar a data', 'reschedule', 'cant make it', 'can t make it', 'cannot make it', 'won t be able', 'will not be able',
  'not be able', 'can t attend', 'cannot attend', 'reprogramar', 'no puedo', 'no podre', 'no podremos', 'no estare',
  'no estaremos', 'no voy', 'no vamos', 'no confirmo', 'cambiar el horario', 'otro dia', 'otro horario',
].map((f) => palavras(f));
const SO_NAO = new Set(['nao', 'no']);

const semCortesia = (toks) => toks.filter((t) => !CORTESIA.has(t));
const temFrase = (core, frase) => ` ${core} `.includes(` ${frase} `);

/** A resposta é uma negação explícita do remarcar ("não quero remarcar", "sem falta")? */
const ehNegada = (core, idioma) => {
  const frase = NEGADAS.find((f) => temFrase(core, f));
  if (!frase) return false;
  const resto = ` ${core} `.replace(` ${frase} `, ' ').trim().split(' ').filter(Boolean);
  return !algumEm(resto, negacoesDo(idioma)) && todosEm(resto, CONFIRMA_CHAVE, CONFIRMA_LIGA);
};

const confirmaEstrito = (toks, idioma) =>
  toks.length > 0 &&
  !algumEm(toks, negacoesDo(idioma)) &&
  !algumEm(toks, REMARCAR_CHAVE) &&
  (CONFIRMA_EXATAS.has(toks.join(' ')) || (algumEm(toks, CONFIRMA_CHAVE) && todosEm(toks, CONFIRMA_CHAVE, CONFIRMA_LIGA)));

const manterEstrito = (toks, idioma) =>
  toks.length > 0 &&
  !algumEm(toks, negacoesDo(idioma)) &&
  !algumEm(toks, REMARCAR_CHAVE) &&
  algumEm(toks, MANTER_CHAVE) &&
  todosEm(toks, MANTER_CHAVE, MANTER_LIGA);

const presencaEstrita = (toks, idioma) =>
  toks.length > 0 &&
  !algumEm(toks, negacoesDo(idioma)) &&
  !algumEm(toks, REMARCAR_CHAVE) &&
  algumEm(toks, PRESENCA_CHAVE) &&
  todosEm(toks, PRESENCA_CHAVE, PRESENCA_LIGA);

// "Não, vou manter" ≠ "Não vou manter": só a pontuação separa a resposta "não"
// do resto. Sem ela, o "não" nega o verbo seguinte.
const NAO_COM_PAUSA = /^\s*(n[aã]o|no)\s*[,.;:!-]+\s*/i;
const restoAposNao = (bruto) => {
  const m = String(bruto).match(NAO_COM_PAUSA);
  return m ? semCortesia(tokens(String(bruto).slice(m[0].length))) : null;
};

/** Véspera / 2º pedido: 1 confirma, 2 remarca (só leva à certeza). */
const lerConfirmacao = (bruto, idioma) => {
  const toks = semCortesia(tokens(bruto));
  const core = toks.join(' ');
  if (!core) return null;
  const aposNao = restoAposNao(bruto);
  if (aposNao) {
    // "Não, não vou faltar" confirma; "Não, tudo certo" se contradiz; o resto é "não vou".
    if (ehNegada(aposNao.join(' '), idioma)) return 1;
    return confirmaEstrito(aposNao, idioma) ? null : 2;
  }
  if (ehNegada(core, idioma)) return 1;
  if (SO_NAO.has(core) && (core === 'nao' || idioma !== 'pt')) return 2;
  if (REMARCAR_FRASES.some((f) => temFrase(core, f)) || algumEm(toks, REMARCAR_CHAVE)) return 2;
  return confirmaEstrito(toks, idioma) ? 1 : null;
};

/** "Quer mesmo remarcar?": 1 mantém, 2 remarca de verdade (libera o horário). */
const lerCerteza = (bruto, idioma) => {
  const toks = semCortesia(tokens(bruto));
  const core = toks.join(' ');
  if (!core) return null;
  const aposNao = restoAposNao(bruto);
  if (aposNao) {
    if (!aposNao.length || ehNegada(aposNao.join(' '), idioma)) return 1;
    return manterEstrito(aposNao, idioma) || presencaEstrita(aposNao, idioma) ? 1 : null;
  }
  if (ehNegada(core, idioma)) return 1;
  if (SO_NAO.has(core) && (core === 'nao' || idioma !== 'pt')) return 1;
  if (!algumEm(toks, negacoesDo(idioma)) && CERTEZA_REMARCA_EXATAS.has(core)) return 2;
  if (manterEstrito(toks, idioma) || presencaEstrita(toks, idioma)) return 1;
  return null;
};

const interpretarSemNumero = (pergunta, bruto, idioma) =>
  pergunta === 'certeza' ? lerCerteza(bruto, idioma) : lerConfirmacao(bruto, idioma);

/**
 * Interpreta a resposta da família. pergunta: 'confirmacao' (1 confirma, 2 remarca)
 * ou 'certeza' (1 mantém, 2 remarca). Devolve 1, 2 ou null (não é resposta).
 */
const interpretarResposta = (pergunta, texto, idioma = 'pt') => {
  const bruto = String(texto || '').trim();
  if (!bruto || /[?¿]/.test(bruto) || curtaDemais(bruto)) return null;
  const lingua = IDIOMAS.includes(idioma) ? idioma : 'pt';
  const numero = numeroEscolhido(bruto);
  if (numero === null) return interpretarSemNumero(pergunta, bruto, lingua);
  if (numero !== 1 && numero !== 2) return null;
  const resto = restoDoNumero(bruto);
  if (!semCortesia(resto.split(' ').filter(Boolean)).length) return numero;
  // "1 Confirmo a presença" (opção copiada) vale; "1 preciso remarcar", "2 min"
  // e "1 hora antes vocês mandam o link" não são a opção.
  // Na certeza vale também a opção copiada da véspera ("1 Confirmo a presença",
  // "2 Preciso remarcar") — o número manda, o texto só não pode contradizê-lo.
  let leitura = interpretarSemNumero(pergunta, resto, lingua);
  if (leitura === null && pergunta === 'certeza') leitura = lerConfirmacao(resto, lingua);
  return leitura === numero ? numero : null;
};

// ─── Telefone ────────────────────────────────────────────────────
// Mesma chave do bot de boas-vindas: sem o 9º dígito (a Z-API às vezes o
// omite) e com DDI 55 quando vier só DDD+número.
const chaveTelefone = (telefone) => {
  let d = digitos(telefone);
  if (d.length === 10 || d.length === 11) d = `55${d}`;
  if (d.length === 13 && d.startsWith('55') && d[4] === '9') d = d.slice(0, 4) + d.slice(5);
  return d;
};

// Mesma cura de DDI do send-whatsapp (healBrDdiAusente, incidente 2026-08-23):
// "+28999711222" é DDD 28 sem o 55. Só vale para o padrão inequívoco de número
// BR de quem declarou país BR — um celular do Peru (+51 9…) tem a mesma forma.
// Paridade da lista travada pelo guard.
const DDD_VALIDOS = new Set([
  '11', '12', '13', '14', '15', '16', '17', '18', '19',
  '21', '22', '24', '27', '28',
  '31', '32', '33', '34', '35', '37', '38',
  '41', '42', '43', '44', '45', '46', '47', '48', '49',
  '51', '53', '54', '55',
  '61', '62', '63', '64', '65', '66', '67', '68', '69',
  '71', '73', '74', '75', '77', '79',
  '81', '82', '83', '84', '85', '86', '87', '88', '89',
  '91', '92', '93', '94', '95', '96', '97', '98', '99',
]);

/**
 * Número com DDI (só dígitos) — o que o fluxo grava e manda ao envio.
 * "+" = E.164: o DDI é o do lead. Sem "+", 10–11 dígitos = DDD+número do Brasil.
 */
const numeroComDdi = (telefone, pais = 'BR') => {
  const bruto = String(telefone || '').trim();
  let d = digitos(bruto);
  if (d.startsWith('0')) d = d.slice(1);
  if (!bruto.startsWith('+')) return d.length === 10 || d.length === 11 ? `55${d}` : d;
  const declarouBr = String(pais || 'BR').trim().toUpperCase() === 'BR';
  const semDdiBr = DDD_VALIDOS.has(d.slice(0, 2)) && ((d.length === 11 && d[2] === '9') || d.length === 10);
  return declarouBr && semDdiBr ? `55${d}` : d;
};
const telefoneValido = (comDdi) => comDdi.length >= TELEFONE_MIN && comDdi.length <= TELEFONE_MAX;

// ─── Gate (as duas travas) ───────────────────────────────────────
const normalizarConfig = (bruto) => {
  let v = bruto;
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v);
    } catch {
      v = null;
    }
  }
  if (!v || typeof v !== 'object') return { modo: 'desligado', testadores: [], teste_acelerado: true };
  const modo = ['desligado', 'teste', 'global'].includes(v.modo) ? v.modo : 'desligado';
  const testadores = Array.isArray(v.testadores) ? v.testadores.map(digitos).filter((t) => t.length >= 8) : [];
  return { modo, testadores, teste_acelerado: v.teste_acelerado !== false };
};

const ehTestador = (cfg, telefone) => {
  if (cfg?.modo !== 'teste') return false;
  const alvo = chaveTelefone(telefone);
  return alvo.length >= TELEFONE_MIN && (cfg.testadores || []).some((t) => chaveTelefone(t) === alvo);
};

/** true = pode mandar mensagem para este telefone agora. Qualquer dúvida = não. */
const gateLiberado = (fluxo, cfg, telefone) => {
  if (!fluxo || fluxo.ativo !== true) return false;
  if (cfg?.modo === 'global') return true;
  if (cfg?.modo === 'teste') return ehTestador(cfg, telefone);
  return false;
};

const ehExecucaoDaPresenca = (execucao) => execucao?.variaveis?.programa === PROGRAMA;

// ─── Datas ───────────────────────────────────────────────────────
const FORMATO = {
  pt: { locale: 'pt-BR', data: { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' }, hora: { hour: '2-digit', minute: '2-digit' } },
  en: { locale: 'en-US', data: { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }, hora: { hour: 'numeric', minute: '2-digit', hour12: true } },
  es: { locale: 'es-ES', data: { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }, hora: { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } },
};
const limparEspacos = (s) => String(s).replace(/[\u202f\u00a0]/g, ' ');

/** Data e hora no costume do idioma, sempre no horário de Brasília (igual à "Reunião confirmada"). */
const formatarDataHora = (idioma, inicioMs) => {
  const f = FORMATO[IDIOMAS.includes(idioma) ? idioma : 'pt'];
  const d = new Date(inicioMs);
  return {
    data: limparEspacos(d.toLocaleDateString(f.locale, { ...f.data, timeZone: FUSO })),
    hora: limparEspacos(d.toLocaleTimeString(f.locale, { ...f.hora, timeZone: FUSO })),
  };
};

const diaEmBrasilia = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: FUSO });
/** A reunião cai "amanhã" (no calendário de Brasília) visto de `agoraMs`? */
const ehAmanha = (inicioMs, agoraMs) => diaEmBrasilia(inicioMs) === diaEmBrasilia(agoraMs + 24 * HORA);

// ─── Mensagens ───────────────────────────────────────────────────
const textosDo = (idioma) => TEXTOS[IDIOMAS.includes(idioma) ? idioma : 'pt'];
const preencher = (modelo, vars) =>
  Object.entries(vars).reduce((s, [chave, valor]) => s.split(`{${chave}}`).join(valor), modelo);

const varsDaReuniao = (v) => {
  const idioma = IDIOMAS.includes(v.idioma) ? v.idioma : 'pt';
  const { data, hora } = formatarDataHora(idioma, Date.parse(v.inicio));
  return {
    responsavel_nome: v.nome_responsavel || textosDo(idioma).nome_padrao,
    atleta_nome: v.nome_atleta || '',
    data_reuniao: data,
    hora_reuniao: hora,
  };
};

const montarMensagem = (tipo, v, extra = {}) => preencher(textosDo(v.idioma)[tipo], { ...varsDaReuniao(v), ...extra });

const montarAvisoCeo = (tipo, v, { liberado = true } = {}) => {
  const { data, hora } = formatarDataHora('pt', Date.parse(v.inicio));
  const texto = preencher(TEXTOS.ceo[tipo], {
    atleta_nome: v.nome_atleta || 'Atleta',
    responsavel_nome: v.nome_responsavel || 'Responsável',
    data_reuniao: data,
    hora_reuniao: hora,
  });
  return liberado ? texto : `${texto}\n\n${TEXTOS.ceo.remarcada_sem_liberar}`;
};

// ─── Deal ────────────────────────────────────────────────────────
const umObjeto = (v) => (Array.isArray(v) ? v[0] || null : v || null);
const texto = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** Linha do PostgREST (deal + atleta + formulário + responsável) → o que o fluxo usa. */
const normalizarDeal = (row) => {
  if (!row) return null;
  const atleta = umObjeto(row.atleta);
  const form = umObjeto(atleta?.form);
  const responsavel = umObjeto(atleta?.responsavel);
  const inicio = Date.parse(row.reuniao_data || '');
  const eventoId = texto(row.google_calendar_event_id);
  return {
    id: row.id,
    etapa: row.etapa,
    removido: Boolean(row.deleted_at),
    inicio: Number.isNaN(inicio) ? null : inicio,
    inicioIso: Number.isNaN(inicio) ? null : new Date(inicio).toISOString(),
    agendadaEm: row.reuniao_agendada_at ? Date.parse(row.reuniao_agendada_at) : null,
    eventoId,
    // Identidade da reunião: evento + horário (o mesmo evento arrastado é outra reunião).
    evento: Number.isNaN(inicio)
      ? null
      : eventoId
        ? `${eventoId}@${new Date(inicio).toISOString()}`
        : `inicio:${new Date(inicio).toISOString()}`,
    link: texto(row.reuniao_link),
    statusConfirmacao: row.reuniao_confirmacao || null,
    eventoConfirmacao: row.reuniao_confirmacao_evento || null,
    formId: form?.id || null,
    atletaNome: texto(form?.athlete_name) || texto(atleta?.nome_completo),
    responsavelNome: texto(form?.guardian_name) || texto(responsavel?.nome),
    telefone: texto(form?.guardian_whatsapp) || texto(responsavel?.whatsapp) || texto(form?.athlete_whatsapp),
    pais: texto(form?.address_country) || 'BR',
    idioma: IDIOMAS.includes(form?.idioma) ? form.idioma : 'pt',
  };
};

/** Por que a execução não vale mais para este deal (null = ainda vale). */
const motivoDealMudou = (deal, v) => {
  if (!deal || deal.removido) return 'deal_removido';
  if (deal.evento !== v.evento) return 'reuniao_mudou';
  if (deal.etapa !== ETAPA_DEAL_COM_REUNIAO) return 'etapa_mudou';
  return null;
};

/** Primeiro passo de uma reunião recém-vista. null = não há o que fazer. */
const planoInicial = (deal, agoraMs, acelerado) => {
  const falta = deal.inicio - agoraMs;
  if (falta <= ANTES_UMA_HORA_MS / 6) return null; // começa em menos de 10 min
  const antecedenciaOk = deal.agendadaEm == null || deal.inicio - deal.agendadaEm >= ANTECEDENCIA_MINIMA_MS;
  if ((antecedenciaOk || acelerado) && falta > ANTES_SEGUNDO_MS) {
    const quando = acelerado ? agoraMs : Math.max(agoraMs, deal.inicio - ANTES_CONFIRMACAO_MS);
    return { proximo: PASSO.CONFIRMACAO, retomarEm: quando };
  }
  return { proximo: PASSO.UMA_HORA, retomarEm: Math.max(agoraMs, deal.inicio - ANTES_UMA_HORA_MS) };
};

const slugAgenda = (formId) => `a${crypto.createHash('sha256').update(String(formId)).digest('hex').slice(0, 7)}`;

// ════════════════════════════════════════════════════════════════
// Núcleo.
//   repo:  acesso a dados (ver criarRepoSupabase)
//   envio: { enviar({ telefone, nome, texto, card }) → { enviado, incerto, motivo },
//            (telefone = número COM DDI, só dígitos — quem envia põe o "+")
//            enviarFollowup(record) → { enviado, motivo },
//            liberarHorario({ dealId, eventoId }) → { liberado, motivo } }
// ════════════════════════════════════════════════════════════════
function criarPresenca({
  repo,
  envio,
  registrarEvento = async () => {},
  log = () => {},
  agora = () => Date.now(),
  env = {},
  esperar = (ms) => new Promise((r) => setTimeout(r, ms)),
}) {
  const iso = (ms) => new Date(ms).toISOString();

  const lerTravas = async () => {
    const [fluxo, cfg] = await Promise.all([repo.lerFluxo(), repo.lerConfig()]);
    return { fluxo, cfg: normalizarConfig(cfg) };
  };

  const evento = (exec, acao, detalhe = {}) =>
    registrarEvento(exec.id, exec.fluxo_id, null, TIPO_DO_EVENTO[acao] || 'bloco_executado', {
      programa: PROGRAMA,
      deal_id: exec.variaveis?.deal_id,
      acao,
      ...(acao === 'envio_incerto' ? { incerto: true } : {}),
      ...detalhe,
    });

  /**
   * Grava o estado e SOLTA o lock — todo caminho do tick e da resposta termina
   * aqui. Só grava se o lock ainda é o nosso: perdeu (venceu e outro pegou) =
   * não sobrescreve o trabalho do outro e para por aqui.
   */
  const salvar = async (exec, v, { status, retomarEm = null, concluir = false }) => {
    const patch = { variaveis: v, lock_until: null, retomar_em: retomarEm == null ? null : iso(retomarEm) };
    if (status) patch.status = status;
    if (concluir) {
      patch.status = 'concluida';
      patch.concluida_em = iso(agora());
      patch.retomar_em = null;
    }
    const gravou = await repo.salvarExecucao(exec.id, patch, exec.lock_until || null);
    if (gravou === false) {
      log('WARN', 'presenca_lock_perdido', { execucao: exec.id });
      throw Object.assign(new Error('lock_perdido'), { code: 'lock_perdido' });
    }
  };
  const soltar = (exec) => repo.liberarExecucao(exec.id, exec.lock_until || null);

  const encerrar = async (exec, v, motivo) => {
    const nv = { ...v, motivo_fim: motivo };
    await salvar(exec, nv, { concluir: true });
    await evento(exec, 'concluiu', { motivo });
    return { acao: 'encerrada', motivo };
  };

  const statusDaEtapa = (etapa) => (etapa === ETAPA.AGUARDANDO || etapa === ETAPA.CERTEZA ? 'aguardando_resposta' : 'ativa');

  const marcarDeal = async (v, status) => {
    try {
      await repo.marcarDeal({ dealId: v.deal_id, evento: v.evento, eventoId: v.evento_id || null, status, em: iso(agora()) });
    } catch (e) {
      log('WARN', 'presenca_deal_status_falhou', { deal_id: v.deal_id, status, error: e.message });
    }
  };

  // Resposta ambígua (timeout, 5xx que não é o 503 da Z-API fora) pode ter
  // entregado: conta como enviada para nunca mandar a mesma mensagem duas vezes.
  const enviarFamilia = async (exec, v, tipo, { card = null, extra = {} } = {}) => {
    let r;
    try {
      r = await envio.enviar({
        telefone: v.telefone,
        nome: v.nome_atleta,
        texto: montarMensagem(tipo, v, extra),
        card,
      });
    } catch (e) {
      r = { enviado: false, incerto: true, motivo: e.message };
    }
    const ok = r.enviado === true || r.incerto === true;
    const tipoEvento = r.enviado ? 'mensagem_enviada' : r.incerto ? 'envio_incerto' : 'envio_falhou';
    await evento(exec, tipoEvento, { mensagem: tipo, motivo: r.motivo || null });
    if (!r.enviado) log('WARN', 'presenca_envio_falhou', { execucao: exec.id, mensagem: tipo, motivo: r.motivo, incerto: r.incerto === true });
    return ok;
  };

  // Aviso interno: WhatsApp do CEO (se configurado) + sininho do Engine.
  const avisarCeo = async (exec, v, tipo, opcoes = {}) => {
    const textoCeo = montarAvisoCeo(tipo, v, opcoes);
    let whatsapp = false;
    if (env.CEO_WHATSAPP) {
      try {
        const r = await envio.enviar({ telefone: numeroComDdi(env.CEO_WHATSAPP), nome: 'CEO', texto: textoCeo, card: null });
        whatsapp = r.enviado === true;
      } catch (e) {
        log('WARN', 'presenca_aviso_ceo_falhou', { tipo, error: e.message });
      }
    }
    try {
      await repo.notificarEquipe({
        titulo: tipo === 'remarcada' ? 'Reunião remarcada' : 'Reunião sem confirmação',
        mensagem: textoCeo.replace(/\*/g, ''),
        link: `/pipeline?deal=${v.deal_id}`,
      });
    } catch (e) {
      log('WARN', 'presenca_notificacao_falhou', { tipo, error: e.message });
    }
    await evento(exec, 'aviso_ceo', { tipo, whatsapp });
  };

  // ─── Materialização: uma execução por reunião vista ────────────
  const materializar = async () => {
    const { fluxo, cfg } = await lerTravas();
    if (!fluxo || fluxo.ativo !== true || cfg.modo === 'desligado') return { criadas: 0, motivo: 'desligado' };
    const t = agora();
    const acelerado = cfg.modo === 'teste' && cfg.teste_acelerado;
    const janela = acelerado ? JANELA_MATERIALIZAR_TESTE_MS : JANELA_MATERIALIZAR_MS;
    const deals = (await repo.listarDealsComReuniao(iso(t), iso(t + janela))).map(normalizarDeal);
    const abertas = await repo.listarExecucoesAbertas(fluxo.id);
    // Duas linhas de deal para a mesma reunião da mesma família = uma conversa só.
    const ocupadas = new Set(abertas.map((e) => `${chaveTelefone(e.variaveis?.telefone)}|${e.variaveis?.inicio}`));

    let criadas = 0;
    for (const deal of deals) {
      try {
        if (!deal?.inicio || !deal.evento || deal.etapa !== ETAPA_DEAL_COM_REUNIAO || deal.removido) continue;
        if (deal.statusConfirmacao === STATUS_DEAL.REMARCADA && deal.eventoConfirmacao === deal.evento) continue;
        const telefone = numeroComDdi(deal.telefone, deal.pais);
        if (!telefoneValido(telefone)) continue;
        if (!gateLiberado(fluxo, cfg, telefone)) continue;
        const chave = `${chaveTelefone(telefone)}|${deal.inicioIso}`;
        if (ocupadas.has(chave)) continue;
        const plano = planoInicial(deal, t, acelerado);
        if (!plano) continue;

        const contato = await repo.obterContato(telefone, deal.responsavelNome);
        if (!contato?.id) continue;
        const variaveis = {
          programa: PROGRAMA,
          versao: 1,
          deal_id: deal.id,
          evento: deal.evento,
          evento_id: deal.eventoId,
          inicio: deal.inicioIso,
          telefone,
          idioma: deal.idioma,
          nome_responsavel: deal.responsavelNome,
          nome_atleta: deal.atletaNome,
          form_id: deal.formId,
          etapa: ETAPA.AGENDADA,
          proximo: plano.proximo,
          tentativas: 0,
        };
        const exec = await repo.criarExecucao({
          fluxoId: fluxo.id,
          contatoId: contato.id,
          dedupeKey: `confirmacao:${deal.id}:${deal.evento}`.slice(0, 250),
          variaveis,
          retomarEm: iso(plano.retomarEm),
        });
        if (!exec) continue; // já existe (UNIQUE) — outro tick criou
        ocupadas.add(chave);
        criadas += 1;
        await evento(exec, 'entrou', { proximo: plano.proximo });
      } catch (e) {
        log('ERROR', 'presenca_materializar_deal_falhou', { deal_id: deal?.id, error: e.message });
      }
    }
    return { criadas, avaliadas: deals.length };
  };

  // ─── Passos do tick ────────────────────────────────────────────
  const reagendarEnvio = async (exec, v, limiteMs, proximoSeEsgotar) => {
    const t = agora();
    const tentativas = (v.tentativas || 0) + 1;
    if (tentativas < MAX_TENTATIVAS && t + RETRY_ENVIO_MS < limiteMs) {
      await salvar(exec, { ...v, tentativas }, { status: exec.status, retomarEm: t + RETRY_ENVIO_MS });
      return { acao: 'retentar' };
    }
    return proximoSeEsgotar({ ...v, tentativas: 0 });
  };

  const irParaUmaHora = async (exec, v, motivo) => {
    const inicio = Date.parse(v.inicio);
    const nv = { ...v, proximo: PASSO.UMA_HORA, tentativas: 0 };
    await salvar(exec, nv, { status: statusDaEtapa(nv.etapa), retomarEm: Math.max(agora(), inicio - ANTES_UMA_HORA_MS) });
    if (motivo) await evento(exec, 'passo_pulado', { passo: v.proximo, motivo });
    return { acao: 'pulou', motivo };
  };

  const passoConfirmacao = async (exec, v) => {
    const t = agora();
    const inicio = Date.parse(v.inicio);
    if (t >= inicio - ANTES_SEGUNDO_MS) return irParaUmaHora(exec, v, 'confirmacao_atrasada');
    if (!ehAmanha(inicio, t)) {
      // Ainda é depois de amanhã: espera a véspera. Já é hoje: "Amanhã" seria mentira.
      if (inicio - t > ANTES_CONFIRMACAO_MS) {
        await salvar(exec, v, { status: 'ativa', retomarEm: inicio - ANTES_CONFIRMACAO_MS });
        return { acao: 'aguardando_vespera' };
      }
      return irParaUmaHora(exec, v, 'reuniao_hoje');
    }
    const ok = await enviarFamilia(exec, v, 'confirmacao');
    if (!ok) return reagendarEnvio(exec, v, inicio - ANTES_SEGUNDO_MS, (nv) => irParaUmaHora(exec, nv, 'confirmacao_nao_enviada'));
    const nv = { ...v, etapa: ETAPA.AGUARDANDO, confirmacao_em: iso(t), proximo: PASSO.SEGUNDO, tentativas: 0 };
    await salvar(exec, nv, { status: 'aguardando_resposta', retomarEm: inicio - ANTES_SEGUNDO_MS });
    await marcarDeal(nv, STATUS_DEAL.PENDENTE);
    return { acao: 'confirmacao_enviada' };
  };

  const passoSegundo = async (exec, v) => {
    const t = agora();
    const inicio = Date.parse(v.inicio);
    // Só para quem não respondeu (ou parou no meio da pergunta de certeza).
    if (v.etapa !== ETAPA.AGUARDANDO && v.etapa !== ETAPA.CERTEZA) return irParaUmaHora(exec, v, null);
    if (t >= inicio - ANTES_UMA_HORA_MS) return irParaUmaHora(exec, v, 'segundo_atrasado');
    const ok = await enviarFamilia(exec, v, 'segundo_pedido');
    if (!ok) return reagendarEnvio(exec, v, inicio - ANTES_UMA_HORA_MS, (nv) => irParaUmaHora(exec, nv, 'segundo_nao_enviado'));
    const nv = { ...v, etapa: ETAPA.AGUARDANDO, segundo_em: iso(t), proximo: PASSO.UMA_HORA, tentativas: 0 };
    await salvar(exec, nv, { status: 'aguardando_resposta', retomarEm: inicio - ANTES_UMA_HORA_MS });
    return { acao: 'segundo_enviado' };
  };

  const passoUmaHora = async (exec, v, deal) => {
    const t = agora();
    const inicio = Date.parse(v.inicio);
    let nv = { ...v };

    // CEO primeiro: é um aviso só, não depende do envio à família dar certo.
    if (nv.confirmacao_em && nv.etapa !== ETAPA.CONFIRMADA && !nv.ceo_sem_confirmacao_em) {
      await avisarCeo(exec, nv, 'sem_confirmacao');
      nv = { ...nv, ceo_sem_confirmacao_em: iso(t) };
      await marcarDeal(nv, STATUS_DEAL.SEM_RESPOSTA);
    }

    if (!nv.uma_hora_em) {
      const link = await repo.linkReuniao(deal.link, nv.nome_atleta);
      if (!link) {
        await evento(exec, 'passo_pulado', { passo: PASSO.UMA_HORA, motivo: 'sem_link_reuniao' });
        log('WARN', 'presenca_sem_link_reuniao', { deal_id: nv.deal_id });
        nv = { ...nv, uma_hora_em: 'sem_link' };
      } else {
        const ok = await enviarFamilia(exec, nv, 'uma_hora', { extra: { link_reuniao: link } });
        if (!ok) {
          const tentativas = (nv.tentativas || 0) + 1;
          if (tentativas < MAX_TENTATIVAS && t + RETRY_ENVIO_MS < inicio) {
            await salvar(exec, { ...nv, tentativas }, { status: statusDaEtapa(nv.etapa), retomarEm: t + RETRY_ENVIO_MS });
            return { acao: 'retentar' };
          }
          nv = { ...nv, uma_hora_em: 'falhou' };
        } else {
          nv = { ...nv, uma_hora_em: iso(t) };
        }
      }
    }

    // Fica aberta até a hora da reunião: um "1" atrasado ainda recebe a confirmação.
    nv = { ...nv, proximo: PASSO.FIM, tentativas: 0 };
    await salvar(exec, nv, { status: statusDaEtapa(nv.etapa), retomarEm: inicio });
    return { acao: 'uma_hora' };
  };

  const passoFollowup = async (exec, v, deal, cfg) => {
    const t = agora();
    // Agendou de novo (o deal aponta para outro evento): a reunião nova tem a
    // própria execução — o Follow-up 1 não sai. Vale mesmo se a reunião nova
    // já passou (agendou para dentro das 48h): "você não agendou" seria mentira.
    if (deal && !deal.removido && deal.evento && deal.evento !== v.evento) {
      return encerrar(exec, v, 'reagendou');
    }
    if (!deal || deal.removido || deal.etapa !== ETAPA_DEAL_COM_REUNIAO) return encerrar(exec, v, 'deal_mudou');
    // O "remarcada" já foi consumido pelo calendar-webhook: a família agendou de
    // novo e, sem o horário antigo liberado, a reconciliação voltou o deal para ele.
    if (deal.statusConfirmacao !== STATUS_DEAL.REMARCADA || deal.eventoConfirmacao !== v.evento) {
      return encerrar(exec, v, 'reagendou');
    }

    const ativas = await repo.lerAtivas();
    if (ativas?.followup_1 === false) return encerrar(exec, v, 'followup_desligado');
    const record = v.form_id ? await repo.lerFormulario(v.form_id) : null;
    if (!record) return encerrar(exec, v, 'sem_formulario');
    // O template do Follow-up 1 escreve para o atleta E para o responsável:
    // no modo teste os dois números precisam ser de teste.
    if (cfg.modo === 'teste') {
      const numeros = [record.guardian_whatsapp, record.athlete_whatsapp].filter((n) => digitos(n).length >= 8);
      if (!numeros.every((n) => ehTestador(cfg, n))) return encerrar(exec, v, 'followup_pulado_teste');
    }

    let r;
    try {
      r = await envio.enviarFollowup(record);
    } catch (e) {
      r = { enviado: false, repetir: false, motivo: e.message }; // timeout: pode ter saído
    }
    await evento(exec, r.enviado ? 'mensagem_enviada' : 'envio_falhou', { mensagem: 'followup_1', motivo: r.motivo || null });
    if (r.enviado) return encerrar(exec, { ...v, followup_em: iso(t) }, 'followup_enviado');
    // Só repete quando é CERTO que nada saiu (Z-API fora, 503). O resto encerra:
    // o template escreve para duas pessoas e repetir duplicaria a mensagem.
    const tentativas = (v.tentativas || 0) + 1;
    if (r.repetir !== true || tentativas >= MAX_TENTATIVAS) return encerrar(exec, v, `followup_${r.motivo || 'falhou'}`.slice(0, 60));
    await salvar(exec, { ...v, tentativas }, { status: 'ativa', retomarEm: t + RETRY_FOLLOWUP_MS });
    return { acao: 'retentar' };
  };

  const processarTick = async (execucao) => {
    const exec = await repo.travarExecucao(execucao.id, { vencida: true });
    if (!exec) return { acao: 'ocupada' };
    const v = { ...(exec.variaveis || {}) };
    try {
      const t = agora();
      const deal = normalizarDeal(await repo.lerDeal(v.deal_id));

      if (v.proximo !== PASSO.FOLLOWUP) {
        const mudou = motivoDealMudou(deal, v);
        if (mudou) return encerrar(exec, v, mudou);
        if (t >= Date.parse(v.inicio)) return encerrar(exec, v, v.proximo === PASSO.FIM ? 'reuniao' : 'reuniao_passou');
      } else if (v.followup_limite && t > Date.parse(v.followup_limite)) {
        return encerrar(exec, v, 'followup_expirado');
      }

      const { fluxo, cfg } = await lerTravas();
      if (!gateLiberado(fluxo, cfg, v.telefone)) {
        await salvar(exec, v, { status: exec.status, retomarEm: t + ADIAMENTO_DESLIGADO_MS });
        return { acao: 'desligado' };
      }

      switch (v.proximo) {
        case PASSO.CONFIRMACAO:
          return await passoConfirmacao(exec, v);
        case PASSO.SEGUNDO:
          return await passoSegundo(exec, v);
        case PASSO.UMA_HORA:
          return await passoUmaHora(exec, v, deal);
        case PASSO.FOLLOWUP:
          return await passoFollowup(exec, v, deal, cfg);
        case PASSO.FIM:
          return await encerrar(exec, v, 'reuniao');
        default:
          return await encerrar(exec, v, 'passo_desconhecido');
      }
    } catch (e) {
      if (e.code === 'lock_perdido') return { acao: 'lock_perdido' };
      log('ERROR', 'presenca_tick_falhou', { execucao: exec.id, error: e.message });
      try {
        await salvar(exec, v, { status: exec.status, retomarEm: agora() + RETRY_ENVIO_MS });
      } catch (e2) {
        log('ERROR', 'presenca_liberar_falhou', { execucao: exec.id, error: e2.message });
      }
      return { acao: 'erro' };
    }
  };

  // ─── Resposta da família ───────────────────────────────────────
  // Cada helper recebe `lembrar` (guarda o id da mensagem tratada): só os
  // caminhos de sucesso o aplicam — falha de envio deixa a reentrega tentar de novo.
  const confirmar = async (exec, v, lembrar = (x) => x) => {
    const ok = await enviarFamilia(exec, v, 'confirmada');
    if (!ok) {
      await salvar(exec, v, { status: exec.status, retomarEm: exec.retomar_em ? Date.parse(exec.retomar_em) : null });
      return { tratou: true, acao: 'envio_falhou' };
    }
    const inicio = Date.parse(v.inicio);
    // Confirmou: o 2º pedido não sai mais; o link de 1h antes continua.
    const proximo = v.uma_hora_em ? PASSO.FIM : PASSO.UMA_HORA;
    const retomarEm = proximo === PASSO.FIM ? inicio : Math.max(agora(), inicio - ANTES_UMA_HORA_MS);
    const nv = lembrar({ ...v, etapa: ETAPA.CONFIRMADA, confirmada_em: iso(agora()), proximo, tentativas: 0 });
    await salvar(exec, nv, { status: 'ativa', retomarEm });
    await marcarDeal(nv, STATUS_DEAL.CONFIRMADA);
    return { tratou: true, acao: 'confirmada' };
  };

  const perguntarCerteza = async (exec, v, lembrar = (x) => x) => {
    const ok = await enviarFamilia(exec, v, 'certeza');
    const retomarAtual = exec.retomar_em ? Date.parse(exec.retomar_em) : null;
    if (!ok) {
      await salvar(exec, v, { status: exec.status, retomarEm: retomarAtual });
      return { tratou: true, acao: 'envio_falhou' };
    }
    const proximo = v.proximo === PASSO.FIM || v.proximo === PASSO.UMA_HORA ? v.proximo : PASSO.SEGUNDO;
    const nv = lembrar({ ...v, etapa: ETAPA.CERTEZA, certeza_em: iso(agora()), proximo });
    await salvar(exec, nv, { status: 'aguardando_resposta', retomarEm: retomarAtual });
    return { tratou: true, acao: 'certeza' };
  };

  const remarcar = async (exec, v, cfg, lembrar = (x) => x) => {
    const linkAgenda = await repo.linkAgenda(v.form_id, v.nome_atleta);
    const card = {
      url: linkAgenda,
      titulo: textosDo(v.idioma).card_agenda.titulo,
      descricao: textosDo(v.idioma).card_agenda.descricao,
      imagem: CARD_AGENDA_IMAGEM,
    };
    const ok = await enviarFamilia(exec, v, 'remarcar', { card, extra: { link_agenda: linkAgenda } });
    if (!ok) {
      await salvar(exec, v, { status: exec.status, retomarEm: exec.retomar_em ? Date.parse(exec.retomar_em) : null });
      return { tratou: true, acao: 'envio_falhou' };
    }
    const t = agora();
    let nv = lembrar({ ...v, etapa: ETAPA.REMARCADA, remarcada_em: iso(t), tentativas: 0 });
    await marcarDeal(nv, STATUS_DEAL.REMARCADA);

    let liberado = false;
    if (v.evento_id) {
      try {
        const r = await envio.liberarHorario({ dealId: v.deal_id, eventoId: v.evento_id });
        liberado = r.liberado === true;
        if (!liberado) log('WARN', 'presenca_liberar_horario_falhou', { deal_id: v.deal_id, motivo: r.motivo });
      } catch (e) {
        log('WARN', 'presenca_liberar_horario_falhou', { deal_id: v.deal_id, error: e.message });
      }
    }
    nv = { ...nv, horario_liberado: liberado };
    await evento(exec, 'horario_liberado', { liberado });
    await avisarCeo(exec, nv, 'remarcada', { liberado });

    const acelerado = cfg.modo === 'teste' && cfg.teste_acelerado;
    const espera = acelerado ? FOLLOWUP_APOS_REMARCAR_TESTE_MS : FOLLOWUP_APOS_REMARCAR_MS;
    nv = { ...nv, proximo: PASSO.FOLLOWUP, followup_limite: iso(t + espera + PRAZO_FOLLOWUP_MS) };
    await salvar(exec, nv, { status: 'ativa', retomarEm: t + espera });
    return { tratou: true, acao: 'remarcada' };
  };

  const travarComEspera = async (id) => {
    for (let i = 0; i <= ESPERAS_OCUPADA_MS.length; i += 1) {
      const travada = await repo.travarExecucao(id, { vencida: false });
      if (travada) return travada;
      if (i < ESPERAS_OCUPADA_MS.length) await esperar(ESPERAS_OCUPADA_MS[i]);
    }
    return null;
  };

  // Irmãos com o mesmo telefone: a resposta vai para a pergunta em aberto
  // (certeza antes de véspera, véspera antes de já confirmada) e, entre iguais,
  // para a que recebeu mensagem por último — é a que a família está lendo.
  const PRIORIDADE_ETAPA = { [ETAPA.CERTEZA]: 0, [ETAPA.AGUARDANDO]: 1, [ETAPA.CONFIRMADA]: 2 };
  const ultimaPergunta = (v) =>
    Math.max(...[v.certeza_em, v.segundo_em, v.confirmacao_em, v.confirmada_em].map((d) => Date.parse(d || '') || 0));
  const ordemDeResposta = (a, b) =>
    PRIORIDADE_ETAPA[a.variaveis.etapa] - PRIORIDADE_ETAPA[b.variaveis.etapa] ||
    ultimaPergunta(b.variaveis) - ultimaPergunta(a.variaveis) ||
    Date.parse(a.variaveis.inicio) - Date.parse(b.variaveis.inicio);

  const jaTratada = (v, messageId) => Boolean(messageId) && (v.mensagens_tratadas || []).includes(messageId);
  const perguntaDa = (etapa) => (etapa === ETAPA.CERTEZA ? 'certeza' : 'confirmacao');

  /**
   * Mensagem 1:1 recebida. { tratou: true } = era resposta a esta conversa e
   * ninguém mais deve respondê-la; { tratou: false } = segue para os outros bots.
   */
  const processarMensagem = async ({ externoId, texto: entrada, messageId = null }) => {
    if (!String(entrada || '').trim()) return { tratou: false };
    const { fluxo, cfg } = await lerTravas();
    if (!fluxo || fluxo.ativo !== true || cfg.modo === 'desligado') return { tratou: false };

    const t = agora();
    const alvo = chaveTelefone(externoId);
    if (alvo.length < TELEFONE_MIN) return { tratou: false };
    const candidatas = (await repo.listarExecucoesAbertas(fluxo.id))
      .filter((e) => chaveTelefone(e.variaveis?.telefone) === alvo)
      .filter((e) => ETAPAS_RESPONDIVEIS.has(e.variaveis?.etapa) && Date.parse(e.variaveis?.inicio) > t)
      .sort(ordemDeResposta);
    // A conversa de uma reunião que mudou (remarcada pelo Calendar/Engine) só
    // fecha no próximo passo dela: a resposta vai para a que ainda vale.
    let alvoExec = null;
    for (const candidata of candidatas) {
      const dealAtual = normalizarDeal(await repo.lerDeal(candidata.variaveis.deal_id));
      if (!motivoDealMudou(dealAtual, candidata.variaveis)) {
        alvoExec = candidata;
        break;
      }
    }
    if (!alvoExec || !gateLiberado(fluxo, cfg, alvoExec.variaveis.telefone)) return { tratou: false };
    // Reentrega da Z-API (mesmo id): já foi tratada — repetir um "2" já lido
    // como "remarcar" apagaria a reunião sem a família ter respondido à certeza.
    if (jaTratada(alvoExec.variaveis, messageId)) return { tratou: true, acao: 'repetida' };

    // A família escreveu olhando para ESTA pergunta.
    const etapaLida = alvoExec.variaveis.etapa;
    const resposta = interpretarResposta(perguntaDa(etapaLida), entrada, alvoExec.variaveis.idioma);
    if (resposta === null) {
      await evento(alvoExec, 'resposta_nao_entendida', { etapa: etapaLida });
      return { tratou: false };
    }

    const exec = await travarComEspera(alvoExec.id);
    if (!exec) {
      // A mensagem continua na caixa do WhatsApp; aqui só fica o rastro.
      log('WARN', 'presenca_resposta_ocupada', { execucao: alvoExec.id });
      await evento(alvoExec, 'resposta_nao_entendida', { etapa: etapaLida, ocupada: true, resposta });
      return { tratou: true, acao: 'ocupada' };
    }
    const v = { ...(exec.variaveis || {}) };
    const lembrar = (nv) =>
      messageId ? { ...nv, mensagens_tratadas: [...(nv.mensagens_tratadas || []), messageId].slice(-MAX_IDS_LEMBRADOS) } : nv;
    try {
      // Estado relido com o lock: o tick (ou a mensagem anterior) pode ter mudado tudo.
      if (!ETAPAS_RESPONDIVEIS.has(v.etapa) || !['ativa', 'aguardando_resposta'].includes(exec.status)) {
        await soltar(exec);
        return { tratou: false };
      }
      if (jaTratada(v, messageId)) {
        await soltar(exec);
        return { tratou: true, acao: 'repetida' };
      }
      // A pergunta mudou enquanto a mensagem esperava (ex.: "não vou conseguir"
      // + "preciso remarcar" em seguida): a 2ª respondeu à pergunta antiga e
      // não vale para a nova — a família ainda nem leu a pergunta de certeza.
      if (v.etapa !== etapaLida) {
        await soltar(exec);
        await evento(exec, 'resposta_nao_entendida', { etapa: v.etapa, superada: etapaLida, resposta });
        return { tratou: true, acao: 'superada' };
      }
      const deal = normalizarDeal(await repo.lerDeal(v.deal_id));
      const mudou = motivoDealMudou(deal, v);
      if (mudou) {
        await encerrar(exec, v, mudou);
        return { tratou: false };
      }
      await evento(exec, 'respondeu', { etapa: v.etapa, resposta });

      if (v.etapa === ETAPA.CONFIRMADA) {
        if (resposta === 1) {
          await salvar(exec, lembrar(v), { status: exec.status, retomarEm: exec.retomar_em ? Date.parse(exec.retomar_em) : null });
          return { tratou: true, acao: 'ja_confirmada' };
        }
        return await perguntarCerteza(exec, v, lembrar);
      }
      if (v.etapa === ETAPA.AGUARDANDO) {
        return resposta === 1 ? await confirmar(exec, v, lembrar) : await perguntarCerteza(exec, v, lembrar);
      }
      // CERTEZA: 1 mantém (vale como confirmação), 2 remarca de verdade.
      return resposta === 1 ? await confirmar(exec, v, lembrar) : await remarcar(exec, v, cfg, lembrar);
    } catch (e) {
      if (e.code === 'lock_perdido') return { tratou: true, acao: 'lock_perdido' };
      log('ERROR', 'presenca_resposta_falhou', { execucao: exec.id, error: e.message });
      try {
        await soltar(exec);
      } catch (e2) {
        log('ERROR', 'presenca_liberar_falhou', { execucao: exec.id, error: e2.message });
      }
      return { tratou: true, acao: 'erro' };
    }
  };

  return { materializar, processarTick, processarMensagem };
}

// ════════════════════════════════════════════════════════════════
// Repositório Supabase (schema public — o motor lê public em todo ambiente).
// ════════════════════════════════════════════════════════════════
const SELECT_DEAL =
  'id,etapa,deleted_at,reuniao_data,reuniao_link,reuniao_agendada_at,google_calendar_event_id,' +
  'reuniao_confirmacao,reuniao_confirmacao_evento,' +
  'atleta:atletas(id,nome_completo,' +
  'form:form_submissions(id,athlete_name,guardian_name,guardian_whatsapp,athlete_whatsapp,idioma,address_country),' +
  'responsavel:responsaveis!atletas_responsavel_id_fkey(nome,whatsapp))';

function criarRepoSupabase({ sb, obterContato, log = () => {}, agora = () => Date.now() }) {
  const cache = { fluxo: { v: undefined, em: 0 }, cfg: { v: undefined, em: 0 } };
  const iso = (ms = 0) => new Date(agora() + ms).toISOString();
  const enc = encodeURIComponent;

  const comCache = async (chave, carregar) => {
    const c = cache[chave];
    if (c.v !== undefined && agora() - c.em < CACHE_TTL_MS) return c.v;
    const v = await carregar();
    cache[chave] = { v, em: agora() };
    return v;
  };

  return {
    lerFluxo: () =>
      comCache('fluxo', async () => {
        const rows = await sb(
          `fluxos?gatilho=eq.${GATILHO}&deleted_at=is.null&select=id,ativo&order=created_at.asc&limit=1`
        );
        return rows[0] || null;
      }),

    lerConfig: () =>
      comCache('cfg', async () => {
        const rows = await sb(`configuracoes_sistema?chave=eq.${CONFIG_CHAVE}&select=valor`);
        return normalizarConfig(rows[0]?.valor);
      }),

    listarDealsComReuniao: (desdeIso, ateIso) =>
      sb(
        `deals?etapa=eq.${ETAPA_DEAL_COM_REUNIAO}&deleted_at=is.null` +
          `&reuniao_data=gte.${enc(desdeIso)}&reuniao_data=lte.${enc(ateIso)}` +
          `&select=${SELECT_DEAL}&order=reuniao_data.asc&limit=${MAX_DEALS_POR_TICK}`
      ),

    lerDeal: async (dealId) => {
      const rows = await sb(`deals?id=eq.${dealId}&select=${SELECT_DEAL}`);
      return rows[0] || null;
    },

    listarExecucoesAbertas: (fluxoId) =>
      sb(
        `fluxo_execucoes?fluxo_id=eq.${fluxoId}&status=in.(ativa,aguardando_resposta)` +
          `&select=id,fluxo_id,contato_id,status,variaveis,retomar_em,lock_until&limit=500`
      ),

    // O contato pode já existir com a grafia que o zapi-inbox grava (com ou sem
    // o 9º dígito): reaproveita pelo final antes de criar outro.
    obterContato: async (telefone, nome) => {
      const tail = digitos(telefone).slice(-8);
      if (tail.length === 8) {
        const rows = await sb(`fluxo_contatos?canal=eq.whatsapp&externo_id=like.*${tail}&select=*&limit=10`);
        const mesmo = rows.find((c) => chaveTelefone(c.externo_id) === chaveTelefone(telefone));
        if (mesmo) return mesmo;
      }
      return obterContato('whatsapp', telefone, nome, null);
    },

    criarExecucao: async ({ fluxoId, contatoId, dedupeKey, variaveis, retomarEm }) => {
      try {
        const rows = await sb('fluxo_execucoes', {
          method: 'POST',
          prefer: 'return=representation',
          body: {
            fluxo_id: fluxoId,
            contato_id: contatoId,
            status: 'ativa',
            dedupe_key: dedupeKey,
            variaveis,
            retomar_em: retomarEm,
          },
        });
        return rows[0] || null;
      } catch (e) {
        if (/duplicate key|23505|409/i.test(e.message)) return null;
        throw e;
      }
    },

    // CAS: lock livre ou vencido. No tick (`vencida`) a linha ainda tem de
    // estar aberta e vencida — outro motor pode ter acabado de mandar a mensagem.
    travarExecucao: async (id, { vencida = false } = {}) => {
      const agoraIso = iso();
      const filtroTick = vencida ? `&status=in.(ativa,aguardando_resposta)&retomar_em=lte.${enc(agoraIso)}` : '';
      const rows = await sb(
        `fluxo_execucoes?id=eq.${id}&or=(lock_until.is.null,lock_until.lt.${enc(agoraIso)})${filtroTick}`,
        { method: 'PATCH', prefer: 'return=representation', body: { lock_until: iso(LOCK_MS) } }
      );
      return rows[0] || null;
    },

    // Com `lockUntil`, só mexe se o lock ainda é o mesmo que travamos (CAS).
    liberarExecucao: (id, lockUntil = null) =>
      sb(`fluxo_execucoes?id=eq.${id}${lockUntil ? `&lock_until=eq.${enc(lockUntil)}` : ''}`, {
        method: 'PATCH',
        body: { lock_until: null },
      }),

    salvarExecucao: async (id, patch, lockUntil = null) => {
      const rows = await sb(`fluxo_execucoes?id=eq.${id}${lockUntil ? `&lock_until=eq.${enc(lockUntil)}` : ''}`, {
        method: 'PATCH',
        prefer: 'return=representation',
        body: patch,
      });
      return Array.isArray(rows) && rows.length > 0;
    },

    // Status no deal, só se o deal ainda aponta para o MESMO evento. A chave
    // gravada leva o horário: o Engine só mostra o status se ele ainda bate.
    marcarDeal: ({ dealId, evento, eventoId, status, em }) => {
      const filtroEvento = eventoId ? `google_calendar_event_id=eq.${enc(eventoId)}` : 'google_calendar_event_id=is.null';
      return sb(`deals?id=eq.${dealId}&${filtroEvento}`, {
        method: 'PATCH',
        body: { reuniao_confirmacao: status, reuniao_confirmacao_em: em, reuniao_confirmacao_evento: evento },
      });
    },

    // Link de marca da reunião (bolsaatletausa.com/meet-strategy-<nome>), o mesmo
    // que a "Reunião confirmada" mandou. Sem ele, só o Meet cru — nunca o link
    // do Calendar do CEO (a família veria "evento não encontrado").
    linkReuniao: async (meetUrl) => {
      const url = texto(meetUrl);
      if (!url) return null;
      try {
        const rows = await sb(
          `links_curtos?destino=eq.${enc(url)}&slug=like.meet-strategy-*&deleted_at=is.null` +
            '&select=slug&order=updated_at.desc&limit=1'
        );
        if (rows[0]?.slug) return `${SITE}/${rows[0].slug}`;
      } catch (e) {
        log('WARN', 'presenca_link_premium_falhou', { error: e.message });
      }
      return /^https:\/\/meet\.google\.com\//i.test(url) ? url : null;
    },

    // Mesmo link curto por lead do send-whatsapp (resolveScheduleUrl): 'a' + 7
    // hex do sha256 do id. Qualquer falha → a agenda fixa.
    linkAgenda: async (formId, atletaNome) => {
      if (!formId) return AGENDA_FIXA;
      const slug = slugAgenda(formId);
      try {
        await sb('links_curtos', {
          method: 'POST',
          prefer: 'return=minimal',
          body: {
            slug,
            destino: AGENDA_FIXA,
            titulo: `Agenda — ${atletaNome || 'lead'}`,
            utm_source: 'whatsapp',
            utm_medium: 'crm',
            utm_content: String(formId),
          },
        });
        return `${SITE}/l/${slug}`;
      } catch (e) {
        if (/duplicate key|23505|409/i.test(e.message)) return `${SITE}/l/${slug}`;
        log('WARN', 'presenca_link_agenda_falhou', { error: e.message });
        return AGENDA_FIXA;
      }
    },

    lerFormulario: async (formId) => {
      const rows = await sb(`form_submissions?id=eq.${formId}&deleted_at=is.null&select=*`);
      return rows[0] || null;
    },

    // Toggles das automações de sistema (/automacoes). Ausente = ativo.
    lerAtivas: async () => {
      const rows = await sb('configuracoes_sistema?chave=eq.sistema_automacoes_ativas&select=valor');
      const v = rows[0]?.valor;
      return v && typeof v === 'object' ? v : {};
    },

    notificarEquipe: async ({ titulo, mensagem, link }) => {
      const destinatarios = await sb('user_profiles?papel=in.(ceo,cto)&ativo=eq.true&select=id');
      for (const d of destinatarios) {
        try {
          await sb('notificacoes', {
            method: 'POST',
            prefer: 'return=minimal',
            body: { destinatario_id: d.id, titulo, mensagem, tipo: 'confirmacao_presenca', severidade: 'alta', link },
          });
        } catch (e) {
          log('WARN', 'presenca_notificacao_falhou', { error: e.message });
        }
      }
    },
  };
}

module.exports = {
  criarPresenca,
  criarRepoSupabase,
  ehExecucaoDaPresenca,
  // funções puras — expostas para o guard de CI
  interpretarResposta,
  normalizarConfig,
  gateLiberado,
  ehTestador,
  chaveTelefone,
  numeroComDdi,
  DDD_VALIDOS,
  normalizarDeal,
  motivoDealMudou,
  planoInicial,
  ehAmanha,
  formatarDataHora,
  montarMensagem,
  montarAvisoCeo,
  slugAgenda,
  TEXTOS,
  PROGRAMA,
  GATILHO,
  CONFIG_CHAVE,
  ETAPA,
  PASSO,
  STATUS_DEAL,
  TIPO_DO_EVENTO,
  ANTES_CONFIRMACAO_MS,
  ANTES_SEGUNDO_MS,
  ANTES_UMA_HORA_MS,
  FOLLOWUP_APOS_REMARCAR_MS,
  PRAZO_FOLLOWUP_MS,
  LOCK_MS,
};
