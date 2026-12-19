'use strict';

// ════════════════════════════════════════════════════════════════════════
// E-mail "Candidatura recebida" em INGLÊS e ESPANHOL — núcleo PURO (sem rede,
// sem env), testável com `node --test` sem dependências
// (tests/mensagens-idioma.test.js).
//
// Origem dos textos: quadro do fluxo de boas-vindas validado pelo CEO
// (artifact ALYVr1RELfVnV5kqkDEyef, ids r10 = EN e r20 = ES). O rodapé não
// está no quadro: usa o copyright do próprio site em cada idioma
// (apps/web/src/i18n/translations/{en,es}.ts) + o aviso de e-mail automático.
//
// PT NÃO mora aqui: o getHtmlTemplate do index.js segue intocado. Idioma
// nulo/desconhecido = PT. E-mail interno (para a equipe) é sempre PT.
// ════════════════════════════════════════════════════════════════════════

const IDIOMAS = ['pt', 'en', 'es'];
const IDIOMA_PADRAO = 'pt';

// Espelho do resolverIdioma de functions/send-whatsapp/idioma.js e
// functions/calendar-webhook/idioma.js (paridade travada pelo guard).
const resolverIdioma = (valor) => {
  if (typeof valor !== 'string') return IDIOMA_PADRAO;
  const base = valor.trim().toLowerCase().split(/[-_]/)[0];
  return IDIOMAS.includes(base) ? base : IDIOMA_PADRAO;
};

const TEXTOS_CANDIDATURA = {
  en: {
    lang: 'en',
    marca: 'BAU Global',
    assunto: 'Application Received - BAU Global',
    badge: 'Application Confirmed',
    tituloResponsavel: 'Application Received: {nome}',
    tituloAtleta: 'Application Received, {nome}',
    paragrafos: [
      'We confirm that we have received your information.',
      "The assessment considers the young athlete's strategic moment, the family's vision, the real feasibility of a qualified placement in the American sports education system, and the limited number of spots in the projects led by BAU Global.",
      'We work with a restricted number of families per cycle, ensuring structured support and a high standard of execution.',
    ],
    destaque: 'Our team will get back to you within 48 business hours with our institutional position on the next steps of the process.',
    botao: 'Visit our website',
    siteUrl: 'https://bolsaatletausa.com/en',
    direitos: 'All rights reserved.',
    automatico: 'This is an automated email, please do not reply.',
  },
  es: {
    lang: 'es',
    marca: 'BAU Global',
    assunto: 'Candidatura Recibida - BAU Global',
    badge: 'Candidatura Confirmada',
    tituloResponsavel: 'Candidatura Recibida: {nome}',
    tituloAtleta: 'Candidatura Recibida, {nome}',
    paragrafos: [
      'Confirmamos la recepción de tu información.',
      'La evaluación considera el momento estratégico del joven atleta, la visión de la familia, la viabilidad real de una inserción cualificada en el sistema educativo deportivo estadounidense y la disponibilidad limitada de plazas en los proyectos conducidos por BAU Global.',
      'Trabajamos con un número restringido de familias por ciclo, garantizando un acompañamiento estructurado y un alto estándar de ejecución.',
    ],
    destaque: 'Nuestro equipo te responderá en un plazo de hasta 48 horas hábiles con el posicionamiento institucional sobre la continuidad del proceso.',
    botao: 'Visitar nuestro sitio',
    siteUrl: 'https://bolsaatletausa.com/es',
    direitos: 'Todos los derechos reservados.',
    automatico: 'Este es un correo automático, por favor no respondas.',
  },
};

// Mesmo escape do sanitize do index.js (nome do atleta vem do formulário).
const escapeHtml = (str) => {
  if (!str || typeof str !== 'string') return '';
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
};

const temTraducao = (idioma) => idioma !== IDIOMA_PADRAO && !!TEXTOS_CANDIDATURA[idioma];

// Mesmo layout do getHtmlTemplate (PT) do index.js, com os textos do idioma.
const htmlCandidatura = (t, nome, tipo, logoUrl, ano) => {
  const cores = { primary: '#1A365D', secondary: '#9B2C2C', accent: '#C53030' };
  const nomeSeguro = escapeHtml(nome);
  const titulo = (tipo === 'athlete' ? t.tituloAtleta : t.tituloResponsavel).split('{nome}').join(nomeSeguro);
  const paragrafos = t.paragrafos
    .map((p) => `                <p style="margin:0 0 18px 0;">\n                  ${escapeHtml(p)}\n                </p>`)
    .join('\n');

  return `<!DOCTYPE html>
<html lang="${t.lang}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${t.marca}</title>
</head>
<body style="margin:0;padding:0;background-color:#f4f4f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;">
  <table role="presentation" style="width:100%;border-collapse:collapse;background-color:#f4f4f4;" cellpadding="0" cellspacing="0">
    <tr>
      <td align="center" style="padding:40px 20px;">
        <table role="presentation" style="max-width:600px;width:100%;border-collapse:collapse;background-color:#ffffff;border-radius:12px;box-shadow:0 4px 6px rgba(0,0,0,0.1);" cellpadding="0" cellspacing="0">

          <!-- Header com Logo -->
          <tr>
            <td style="padding:40px 40px 30px 40px;text-align:center;background:linear-gradient(135deg, ${cores.primary} 0%, #2C5282 100%);border-radius:12px 12px 0 0;">
              <img src="${logoUrl}" alt="${t.marca}" style="max-width:220px;height:auto;display:block;margin:0 auto;">
            </td>
          </tr>

          <!-- Badge -->
          <tr>
            <td style="padding:30px 40px 0 40px;text-align:center;">
              <div style="display:inline-block;background:linear-gradient(90deg, ${cores.secondary} 0%, ${cores.accent} 100%);color:#ffffff;padding:8px 24px;border-radius:20px;font-size:12px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;box-shadow:0 2px 4px rgba(155,44,44,0.2);">
                ${t.badge}
              </div>
            </td>
          </tr>

          <!-- Título -->
          <tr>
            <td style="padding:30px 40px 0 40px;">
              <h1 style="margin:0;color:${cores.primary};font-size:26px;font-weight:700;line-height:1.3;text-align:center;">
                ${titulo}
              </h1>
            </td>
          </tr>

          <!-- Conteúdo -->
          <tr>
            <td style="padding:25px 40px 40px 40px;">
              <div style="color:#2D3748;font-size:16px;line-height:1.7;">
${paragrafos}
                <p style="margin:0;font-weight:600;color:${cores.primary};">
                  ${escapeHtml(t.destaque)}
                </p>
              </div>
            </td>
          </tr>

          <!-- CTA -->
          <tr>
            <td style="padding:0 40px 40px 40px;text-align:center;">
              <a href="${t.siteUrl}" style="display:inline-block;background:linear-gradient(90deg, ${cores.primary} 0%, #2C5282 100%);color:#ffffff;padding:14px 32px;text-decoration:none;border-radius:8px;font-weight:600;font-size:16px;box-shadow:0 2px 4px rgba(26,54,93,0.2);">
                ${t.botao}
              </a>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding:30px 40px;background-color:#F7FAFC;border-radius:0 0 12px 12px;border-top:1px solid #E2E8F0;">
              <p style="margin:0;font-size:13px;color:#718096;text-align:center;line-height:1.6;">
                &copy; ${ano} ${t.marca}. ${t.direitos}<br>
                <span style="font-size:11px;">${t.automatico}</span>
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
};

// { subject, html } do "Candidatura recebida" em EN/ES, ou null para PT
// (→ o chamador usa o getHtmlTemplate de sempre).
// tipo: 'athlete' | 'guardian' (mesmo contrato do getHtmlTemplate).
const montarEmailCandidatura = ({ idioma, nome, tipo, logoUrl, ano }) => {
  if (!temTraducao(idioma)) return null;
  const t = TEXTOS_CANDIDATURA[idioma];
  return {
    subject: t.assunto,
    html: htmlCandidatura(t, nome, tipo, logoUrl, ano ?? new Date().getFullYear()),
  };
};

module.exports = {
  IDIOMAS,
  TEXTOS_CANDIDATURA,
  resolverIdioma,
  montarEmailCandidatura,
};
