// ════════════════════════════════════════════════════════════════════════
// Grafias de um telefone no espelho do WhatsApp (whatsapp_mensagens.phone).
//
// A Z-API grava os dígitos como o WhatsApp entrega: com DDI 55 e, em parte
// dos celulares BR, SEM o 9º dígito; o formulário guarda como a família
// digitou (com/sem 55, com/sem 9). Para achar a conversa do lead buscamos
// todas as grafias plausíveis do mesmo número (mesma regra do tail-matching
// das CFs). Número sem DDD (< 10 dígitos) não casa — melhor nada que errado.
// ════════════════════════════════════════════════════════════════════════

import { analisarTelefone, DDD_VALIDOS } from "@/lib/telefone-analise";

const DDI_BR = "55";
const NACIONAL_COM_NONO = 11;
const NACIONAL_SEM_NONO = 10;
const MIN_DIGITOS = 10;
const MAX_DIGITOS = 15;

/** Número nacional BR válido: DDD sem zero; com 11 dígitos o assinante é celular (começa com 9). */
function ehNacionalBr(n: string): boolean {
  if (!/^[1-9]{2}/.test(n)) return false;
  if (n.length === NACIONAL_COM_NONO) return n[2] === "9";
  return n.length === NACIONAL_SEM_NONO && /[2-9]/.test(n[2]);
}

function nacionalBr(digitos: string): string | null {
  // Sem a validação, um +1 (EUA) de 11 dígitos viraria "DDD 13" brasileiro.
  const comDdi = (digitos.length === 12 || digitos.length === 13) && digitos.startsWith(DDI_BR) ? digitos.slice(2) : null;
  if (comDdi && ehNacionalBr(comDdi)) return comDdi;
  return ehNacionalBr(digitos) ? digitos : null;
}

/** Todas as grafias plausíveis dos telefones informados (sem duplicatas). */
export function variantesTelefone(...telefones: (string | null | undefined)[]): string[] {
  const saida = new Set<string>();
  for (const bruto of telefones) {
    const digitos = String(bruto ?? "").replace(/\D/g, "");
    if (digitos.length < MIN_DIGITOS || digitos.length > MAX_DIGITOS) continue;
    saida.add(digitos);
    const nacional = nacionalBr(digitos);
    if (!nacional) continue;
    const ddd = nacional.slice(0, 2);
    const assinante = nacional.slice(2);
    const formas = new Set([nacional]);
    if (nacional.length === NACIONAL_COM_NONO && assinante.startsWith("9")) formas.add(ddd + assinante.slice(1));
    if (nacional.length === NACIONAL_SEM_NONO) formas.add(`${ddd}9${assinante}`);
    for (const f of formas) {
      saida.add(f);
      saida.add(DDI_BR + f);
    }
  }
  return [...saida];
}

const MIN_DIGITOS_E164 = 8;
/** "+" ou "00" antes do 1º dígito — vale "(+51) …" e "+" colado com caractere invisível da agenda. */
const COM_MAIS = /^\D*[+＋]/;
const COM_ZERO_ZERO = /^\D*00/;
/** (617) 555-0123: agrupamento 3-3-4 dos EUA, que teria os mesmos 10 dígitos de um fixo BR. */
const FORMATO_EUA = /^\D*[2-9]\d{2}\D+\d{3}\D+\d{4}\D*$/;

export type DestinoWhatsApp = { ok: true; e164: string; exibicao: string } | { ok: false; erro: string };

const recusar = (erro: string): DestinoWhatsApp => ({ ok: false, erro });

/** 10 dígitos sem o 55 dito só vale para fixo: celular sem o 9º dígito é número incompleto. */
function ehDestinoBr(n: string, ddiDito: boolean): boolean {
  if (!DDD_VALIDOS.has(n.slice(0, 2))) return false;
  if (n.length === NACIONAL_COM_NONO) return n[2] === "9";
  return n.length === NACIONAL_SEM_NONO && (ddiDito ? /[2-9]/ : /[2-5]/).test(n[2]);
}

function destinoBr(texto: string, digitos: string, internacional: boolean): DestinoWhatsApp {
  const ddiDito = digitos.startsWith(DDI_BR) && digitos.length > NACIONAL_COM_NONO;
  // "+55 99999-8888": o 55 já é o país, então falta o DDD.
  if (!ddiDito && internacional) return recusar("Depois do +55, informe o DDD e o número.");
  if (!ddiDito && FORMATO_EUA.test(texto)) {
    return recusar("Esse formato é dos Estados Unidos. Se for de lá, comece com +1; se for do Brasil, escreva DDD + número.");
  }
  const nacional = ddiDito ? digitos.slice(DDI_BR.length) : digitos;
  if (ehDestinoBr(nacional, ddiDito)) {
    const corte = nacional.length - 4;
    const exibicao = `+55 ${nacional.slice(0, 2)} ${nacional.slice(2, corte)}-${nacional.slice(corte)}`;
    return { ok: true, e164: `+${DDI_BR}${nacional}`, exibicao };
  }
  return recusar(
    "Número não reconhecido. No Brasil: DDD + número (celular tem 9 dígitos, começando com 9). De outro país: comece com + e o código do país.",
  );
}

function destinoEstrangeiro(texto: string, digitos: string, ddiConfiavel: boolean): DestinoWhatsApp {
  if (digitos.length < MIN_DIGITOS_E164 || digitos.length > MAX_DIGITOS) {
    return recusar("Número internacional inválido: use + código do país + número.");
  }
  // "+71 99999-8888" (BR sem o 55, incidente 23/08/2026) tem a mesma forma de
  // "+51 9…" (Peru) ou "+66 9…" (Tailândia). Só a pessoa sabe qual é.
  const ambiguo = digitos.length === NACIONAL_COM_NONO && ehDestinoBr(digitos, false);
  if (ambiguo && !ddiConfiavel && !COM_ZERO_ZERO.test(texto)) {
    return recusar(
      "Esse número pode ser do Brasil sem o 55 ou de outro país. Pergunte à pessoa: se for do Brasil, use +55 e o DDD; se for de outro país, use 00 no lugar do +.",
    );
  }
  return { ok: true, e164: `+${digitos}`, exibicao: `+${digitos}` };
}

/**
 * Número DIGITADO pela pessoa → destino de envio em E.164. Diferente de
 * `variantesTelefone` (que casa conversas), aqui um palpite errado manda a
 * mensagem para um estranho: na dúvida recusa e diz o que falta.
 */
export function normalizarDestinoWhatsApp(bruto: string, ddiConfiavel = false): DestinoWhatsApp {
  const texto = bruto.trim();
  if (/[a-z@]/i.test(texto)) return recusar("Informe um número de telefone (grupos e links não são aceitos).");
  const digitos = texto.replace(/\D/g, "").replace(/^0+/, "");
  const internacional = COM_MAIS.test(texto) || COM_ZERO_ZERO.test(texto);
  if (internacional && !digitos.startsWith(DDI_BR)) return destinoEstrangeiro(texto, digitos, ddiConfiavel);
  return destinoBr(texto, digitos, internacional);
}

/** Telefone do CADASTRO: o país declarado desempata o "+DDD 9…", como na cura da CF. */
export function destinoDoCadastro(telefone: string, pais: string | null): DestinoWhatsApp {
  const problema = analisarTelefone(telefone, pais);
  const corrigido = problema?.tipo === "ddi_ausente_br" ? problema.sugerido : telefone;
  const destino = normalizarDestinoWhatsApp(corrigido, true);
  return destino.ok ? destino : recusar("O telefone do cadastro está incompleto ou inválido. Corrija no Engine ou informe o número no chat.");
}
