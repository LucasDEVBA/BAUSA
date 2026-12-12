'use strict';

// ════════════════════════════════════════════════════════════════════════
// Mensagens pós-formulário em INGLÊS e ESPANHOL — núcleo PURO (sem rede, sem
// env), testável com `node --test` sem dependências
// (tests/mensagens-idioma.test.js).
//
// Origem dos textos: quadro do fluxo de boas-vindas validado pelo CEO
// (artifact ALYVr1RELfVnV5kqkDEyef, seção "Depois do formulário · em inglês e
// espanhol", ids r11–r16 e r21–r26). Copiados como aprovados; só a marcação
// muda para a do WhatsApp (**negrito** → *negrito*, *itálico* → _itálico_) e
// o "{link da agenda}" do quadro vira o placeholder {agenda_url}. A linha
// "📅 Card: …" do quadro é o card de link (CARD_AGENDA), não texto.
//
// Marca: "BAU Global" em EN/ES (como no site); PT segue "Bolsa Atleta USA".
//
// PT NÃO mora aqui: continua nos builders hardcoded + textos editáveis
// (scheduler_mensagens) do index.js, intocados. Idioma nulo, desconhecido ou
// template sem tradução = PT, como sempre foi.
// ════════════════════════════════════════════════════════════════════════

const IDIOMAS = ['pt', 'en', 'es'];
const IDIOMA_PADRAO = 'pt';

// Só estes templates têm versão EN/ES aprovada. Os demais (timing, retomada,
// reativação) seguem em PT para todo mundo.
const TEMPLATES_TRADUZIDOS = ['initial', 'followup_1', 'followup_2'];

// 'en', ' EN ', 'en-US' → 'en'; null, '', 'fr', 123 → 'pt'.
const resolverIdioma = (valor) => {
  if (typeof valor !== 'string') return IDIOMA_PADRAO;
  const base = valor.trim().toLowerCase().split(/[-_]/)[0];
  return IDIOMAS.includes(base) ? base : IDIOMA_PADRAO;
};

const MENSAGENS = {
  en: {
    initial: {
      responsavel: `Hello, *{responsavel_nome}*.

This is *BAU Global*.

We have completed the strategic analysis of *{atleta_nome}*'s profile.

We identified real potential for placement in partner institutions of excellence in the United States, within the structured model of *Smart Sports Education®*.

We have already mapped partner institutions that show consistent alignment with the athlete's profile and current moment.

We work with an intentionally limited number of families per cycle, with the founder's active involvement and the support of a specialized multidisciplinary team, ensuring safety and strategic direction throughout the athlete's entire journey.

✅ *The profile has been selected to move on to the next stage.*

The next step is an *Individual Strategic Meeting* with *Leandro Ribeiro*.
This stage marks the formal start of the project's structuring.

📅 *Schedule the Strategic Meeting:*
{agenda_url}

⏳ _This stage is reserved for a limited time, according to the current cycle._`,
      atleta: `*{atleta_nome}*,

We have completed the analysis of your profile.

We identified *real potential* in you to join institutions of excellence in the United States.

We have already mapped some partner institutions that match your profile and growth potential.

✅ *You have been selected to move on to the next stage.*
Congratulations on this achievement.

The next step is an *Individual Strategic Meeting* with the founder of BAU Global.

At this stage, we will begin structuring your project and turning this potential into a concrete plan toward the United States.

The scheduling link has already been sent to the parent or guardian you listed in the form.

⏳ _Confirmation must happen within the current cycle._`,
    },
    followup_1: {
      responsavel: `Hello, *{responsavel_nome}*.

The Individual Strategic Meeting for *{atleta_nome}* has not been scheduled yet.

Spots for the current cycle are filling up. The profile remains selected, but the reservation is for a limited time.

📅 *Secure your meeting now:*
{agenda_url}

⏳ _This stage is essential to start structuring the project._`,
      atleta: `*{atleta_nome}*,

You still have an open opportunity in the BAU Global selection process.

The link to schedule the Individual Strategic Meeting has already been sent to your parent or guardian.

⚠️ Spots for the current cycle are filling up. Ask your parent or guardian to confirm a time.

_Don't miss this window of opportunity._`,
    },
    followup_2: {
      responsavel: `Hello, *{responsavel_nome}*.

This is our last message about the current selection cycle.

*{atleta_nome}*'s profile has been selected, but the Individual Strategic Meeting is still pending.

If you can't find a time that works, just let us know. We're here to make it easier.

📅 *Schedule now:*
{agenda_url}

_Once the cycle closes, new processes have their own dates and criteria._`,
      atleta: `*{atleta_nome}*,

This is the last step before the selection cycle closes.

Your parent or guardian has not confirmed the Strategic Meeting yet.

_Ask them to schedule it as soon as possible._`,
    },
  },
  es: {
    initial: {
      responsavel: `Hola, *{responsavel_nome}*.

Te escribimos de *BAU Global*.

Concluimos el análisis estratégico del perfil de *{atleta_nome}*.

Identificamos potencial real para su ingreso en instituciones aliadas de excelencia en Estados Unidos, dentro del modelo estructurado de la *Educación Deportiva Inteligente®*.

Ya mapeamos instituciones aliadas que presentan una alineación consistente con el perfil presentado y el momento del atleta.

Trabajamos con un número intencionalmente limitado de familias por ciclo, con acompañamiento activo del fundador y el apoyo de un equipo multidisciplinario especializado, asegurando seguridad y dirección estratégica a lo largo de todo el recorrido del atleta.

✅ *El perfil fue seleccionado para avanzar a la siguiente etapa.*

El próximo paso es una *Reunión Estratégica Individual* con *Leandro Ribeiro*.
Esta etapa marca el inicio formal de la estructuración del proyecto.

📅 *Agenda la Reunión Estratégica:*
{agenda_url}

⏳ _La reserva de esta etapa se mantiene por un período limitado, según el ciclo en curso._`,
      atleta: `*{atleta_nome}*,

Concluimos el análisis de tu perfil.

Identificamos *potencial real* en ti para ingresar en instituciones de excelencia en Estados Unidos.

Ya mapeamos algunas instituciones aliadas que encajan con tu perfil y tu potencial de crecimiento.

✅ *Fuiste seleccionado para avanzar a la siguiente etapa.*
Felicitaciones por este logro.

El próximo paso es una *Reunión Estratégica Individual* con el fundador de BAU Global.

En esta etapa, comenzaremos a estructurar tu proyecto y a transformar ese potencial en un plan concreto rumbo a Estados Unidos.

El enlace para agendar ya fue enviado a tu padre, madre o tutor indicado en el formulario.

⏳ _La confirmación debe hacerse dentro del ciclo vigente._`,
    },
    followup_1: {
      responsavel: `Hola, *{responsavel_nome}*.

La Reunión Estratégica Individual de *{atleta_nome}* aún no ha sido agendada.

Las plazas del ciclo actual se están completando. El perfil sigue seleccionado, pero la reserva es por tiempo limitado.

📅 *Asegura la reunión ahora:*
{agenda_url}

⏳ _Esta etapa es fundamental para iniciar la estructuración del proyecto._`,
      atleta: `*{atleta_nome}*,

Todavía tienes una oportunidad abierta en el proceso de selección de BAU Global.

El enlace para agendar la Reunión Estratégica Individual ya fue enviado a tu padre, madre o tutor.

⚠️ Las plazas del ciclo actual se están completando. Pídele que confirme el horario.

_No pierdas esta ventana de oportunidad._`,
    },
    followup_2: {
      responsavel: `Hola, *{responsavel_nome}*.

Este es nuestro último contacto sobre el ciclo actual de selección.

El perfil de *{atleta_nome}* fue seleccionado, pero la Reunión Estratégica Individual sigue pendiente.

Si no logras encajar un horario, solo avísanos: estamos aquí para facilitarlo.

📅 *Agenda ahora:*
{agenda_url}

_Tras el cierre del ciclo, los nuevos procesos tienen fechas y criterios propios._`,
      atleta: `*{atleta_nome}*,

Última etapa antes del cierre del ciclo de selección.

Tu padre, madre o tutor aún no ha confirmado la Reunión Estratégica.

_Pídele que la agende lo antes posible._`,
    },
  },
};

// Card do link de agendamento (preview do WhatsApp no envio ao responsável).
// Título = linha "📅 Card: …" do quadro. A descrição não está no quadro: é a
// do PT ("Agende sua Reunião Estratégica com Leandro Ribeiro - Bolsa Atleta
// USA") com os termos aprovados de cada idioma.
const CARD_AGENDA = {
  en: {
    titulo: 'Individual Strategic Meeting - Leandro Ribeiro',
    descricao: 'Schedule your Strategic Meeting with Leandro Ribeiro - BAU Global',
  },
  es: {
    titulo: 'Reunión Estratégica Individual - Leandro Ribeiro',
    descricao: 'Agenda tu Reunión Estratégica con Leandro Ribeiro - BAU Global',
  },
};

// Nome ausente no lead (raro: o formulário exige os dois) — mesmo papel dos
// fallbacks 'Atleta' / 'Responsável' / 'seu(sua) filho(a)' do PT.
const NOMES_PADRAO = {
  en: { atleta: 'Athlete', atletaParaResponsavel: 'your child', responsavel: 'Parent/Guardian' },
  es: { atleta: 'Atleta', atletaParaResponsavel: 'tu hijo(a)', responsavel: 'Familia' },
};

// Mesma regra do PT: interpolação por split/join (nunca String.replace, que
// interpreta "$&" e afins vindos do nome digitado no formulário).
const preencher = (texto, vars) => {
  let saida = texto;
  for (const [placeholder, valor] of Object.entries(vars)) {
    saida = saida.split(placeholder).join(valor);
  }
  return saida;
};

const temTraducao = (idioma, messageType) =>
  idioma !== IDIOMA_PADRAO && TEMPLATES_TRADUZIDOS.includes(messageType) && !!MENSAGENS[idioma];

// Mensagem EN/ES pronta, ou null quando o par idioma/template não tem
// tradução (→ o chamador usa o caminho PT de sempre).
// nomes: { atleta, responsavel } já sanitizados (strings vazias = ausentes).
const montarMensagemTraduzida = ({ idioma, messageType, destinatario, nomes, agendaUrl }) => {
  if (!temTraducao(idioma, messageType)) return null;
  const texto = MENSAGENS[idioma][messageType]?.[destinatario];
  if (!texto) return null;

  const padrao = NOMES_PADRAO[idioma];
  const atleta = nomes?.atleta ||
    (destinatario === 'atleta' ? padrao.atleta : padrao.atletaParaResponsavel);
  return preencher(texto, {
    '{atleta_nome}': atleta,
    '{responsavel_nome}': nomes?.responsavel || padrao.responsavel,
    '{agenda_url}': agendaUrl,
  });
};

module.exports = {
  IDIOMAS,
  TEMPLATES_TRADUZIDOS,
  MENSAGENS,
  CARD_AGENDA,
  resolverIdioma,
  temTraducao,
  montarMensagemTraduzida,
};
