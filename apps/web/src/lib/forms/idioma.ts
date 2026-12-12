/**
 * Idioma gravado em form_submissions.idioma no envio do formulário.
 *
 * É o locale ATIVO da rota (/forms → pt, /en/forms → en, /es/forms → es) no
 * momento do envio — nunca a landing_url, que é a 1ª página da sessão. As
 * mensagens automáticas pós-formulário (e-mail, WhatsApp, confirmação de
 * reunião) saem nesse idioma.
 *
 * Whitelist igual ao CHECK da coluna (migration *_form_submissions_idioma):
 * qualquer outro valor vira "pt", então o cadastro nunca é recusado por causa
 * do idioma. Guard: tests/mensagens-idioma.test.js.
 */
export const IDIOMAS_FORMULARIO = ["pt", "en", "es"] as const;

export type IdiomaFormulario = (typeof IDIOMAS_FORMULARIO)[number];

export function idiomaDoFormulario(locale: string | null | undefined): IdiomaFormulario {
  const base = (locale ?? "").trim().toLowerCase().split(/[-_]/)[0];
  return (IDIOMAS_FORMULARIO as readonly string[]).includes(base) ? (base as IdiomaFormulario) : "pt";
}
