'use strict';

// ════════════════════════════════════════════════════════════════════════
// "Reunião confirmada" (WhatsApp à FAMÍLIA) em INGLÊS e ESPANHOL — núcleo
// PURO (sem rede, sem env), testável com `node --test` sem dependências
// (tests/mensagens-idioma.test.js).
//
// Origem dos textos: quadro do fluxo de boas-vindas validado pelo CEO
// (artifact ALYVr1RELfVnV5kqkDEyef, ids r17 = EN e r27 = ES). Marcação do
// WhatsApp (**negrito** → *negrito*, *itálico* → _itálico_). O fuso fica
// explícito (GMT-3): a família no exterior recebe o horário de Brasília.
//
// A notificação ao CEO é INTERNA e segue em PT (buildCeoMeetingMessage do
// index.js). PT da família também não mora aqui: buildLeadMeetingMessage +
// texto editável meeting_confirmed.lead, intocados. Idioma nulo/desconhecido
// = PT.
// ════════════════════════════════════════════════════════════════════════

const IDIOMAS = ['pt', 'en', 'es'];
const IDIOMA_PADRAO = 'pt';
const FUSO_REUNIAO = 'America/Sao_Paulo';

// Espelho do resolverIdioma de functions/send-whatsapp/idioma.js e
// functions/send-messages/idioma.js (paridade travada pelo guard).
const resolverIdioma = (valor) => {
  if (typeof valor !== 'string') return IDIOMA_PADRAO;
  const base = valor.trim().toLowerCase().split(/[-_]/)[0];
  return IDIOMAS.includes(base) ? base : IDIOMA_PADRAO;
};

const MENSAGEM_REUNIAO = {
  en: `✅ *Individual Strategic Meeting confirmed!*

Hello, *{responsavel_nome}*!

Your meeting with *Leandro Ribeiro* is confirmed.

📅 *Date:* {data_reuniao}
🕐 *Time:* {hora_reuniao} (Brasília time, GMT-3)

_We recommend joining 5 minutes before the scheduled time._

See you soon!
*BAU Global*`,
  es: `✅ *¡Reunión Estratégica Individual confirmada!*

¡Hola, *{responsavel_nome}*!

Tu reunión con *Leandro Ribeiro* está confirmada.

📅 *Fecha:* {data_reuniao}
🕐 *Hora:* {hora_reuniao} (hora de Brasilia, GMT-3)

_Te recomendamos entrar 5 minutos antes del horario agendado._

¡Nos vemos pronto!
*BAU Global*`,
};

// Data e hora no costume de cada idioma, sempre no fuso de Brasília.
// EN: "Friday, December 18, 2026" · "2:00 PM"   ES: "viernes, 18 de diciembre de 2026" · "14:00"
const FORMATO = {
  en: {
    locale: 'en-US',
    data: { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' },
    hora: { hour: 'numeric', minute: '2-digit', hour12: true },
    semData: 'Date to be confirmed',
  },
  es: {
    locale: 'es-ES',
    data: { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' },
    hora: { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' },
    semData: 'Fecha por confirmar',
  },
};

// Card do link da reunião. Não está no quadro: é o card do PT
// ('Reunião Estratégica Individual — Bolsa Atleta USA' / '<data> às <hora>h —
// com Leandro Ribeiro') com os termos aprovados de cada idioma.
const CARD_REUNIAO = {
  en: {
    titulo: 'Individual Strategic Meeting — BAU Global',
    descricao: '{data_reuniao} at {hora_reuniao} — with Leandro Ribeiro',
  },
  es: {
    titulo: 'Reunión Estratégica Individual — BAU Global',
    descricao: '{data_reuniao} a las {hora_reuniao} — con Leandro Ribeiro',
  },
};

const NOME_PADRAO = { en: 'Parent/Guardian', es: 'Familia' };

const temTraducao = (idioma) => idioma !== IDIOMA_PADRAO && !!MENSAGEM_REUNIAO[idioma];

// O ICU novo separa "2:00" de "PM" com espaço estreito (U+202F), que nem todo
// WhatsApp desenha bem: vira espaço comum.
const limparEspacos = (texto) => texto.replace(/[  ]/g, ' ');

const formatarDataHora = (idioma, dateTime) => {
  const f = FORMATO[idioma];
  const instante = dateTime ? new Date(dateTime) : null;
  if (!instante || Number.isNaN(instante.getTime())) {
    return { eventDate: f.semData, eventTime: '' };
  }
  return {
    eventDate: limparEspacos(instante.toLocaleDateString(f.locale, { ...f.data, timeZone: FUSO_REUNIAO })),
    eventTime: limparEspacos(instante.toLocaleTimeString(f.locale, { ...f.hora, timeZone: FUSO_REUNIAO })),
  };
};

const preencher = (texto, vars) => {
  let saida = texto;
  for (const [placeholder, valor] of Object.entries(vars)) {
    saida = saida.split(placeholder).join(valor);
  }
  return saida;
};

// { mensagem, cardTitulo, cardDescricao } em EN/ES, ou null para PT
// (→ o chamador usa o caminho PT de sempre).
// dateTime: event.start.dateTime do Google Calendar (ISO) ou ausente.
const montarConfirmacaoReuniao = ({ idioma, nome, dateTime }) => {
  if (!temTraducao(idioma)) return null;
  const { eventDate, eventTime } = formatarDataHora(idioma, dateTime);
  const vars = {
    '{responsavel_nome}': nome || NOME_PADRAO[idioma],
    '{data_reuniao}': eventDate,
    '{hora_reuniao}': eventTime,
  };
  return {
    mensagem: preencher(MENSAGEM_REUNIAO[idioma], vars),
    cardTitulo: CARD_REUNIAO[idioma].titulo,
    cardDescricao: preencher(CARD_REUNIAO[idioma].descricao, vars),
  };
};

module.exports = {
  IDIOMAS,
  MENSAGEM_REUNIAO,
  resolverIdioma,
  temTraducao,
  formatarDataHora,
  montarConfirmacaoReuniao,
};
