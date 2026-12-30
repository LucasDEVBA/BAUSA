// ════════════════════════════════════════════════════════════════════════
// Grafias de um telefone no espelho do WhatsApp (whatsapp_mensagens.phone).
//
// A Z-API grava os dígitos como o WhatsApp entrega: com DDI 55 e, em parte
// dos celulares BR, SEM o 9º dígito; o formulário guarda como a família
// digitou (com/sem 55, com/sem 9). Para achar a conversa do lead buscamos
// todas as grafias plausíveis do mesmo número (mesma regra do tail-matching
// das CFs). Número sem DDD (< 10 dígitos) não casa — melhor nada que errado.
// ════════════════════════════════════════════════════════════════════════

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

// DDIs reais que têm a "cara" de um celular BR sem o 55 (DDD + 9…): Peru +51 9…,
// Espanha +34 9… (fixo) e Rússia +7 9…. Nesses o "+" da pessoa vale como está.
const DDI_COM_CARA_DE_DDD = new Set(["51", "34", "79"]);
const MIN_DIGITOS_E164 = 8;

export type DestinoWhatsApp = { ok: true; e164: string; exibicao: string } | { ok: false; erro: string };

function exibirBr(nacional: string): string {
  const corte = nacional.length - 4;
  return `+55 ${nacional.slice(0, 2)} ${nacional.slice(2, corte)}-${nacional.slice(corte)}`;
}

/**
 * Número DIGITADO pela pessoa → destino de envio em E.164. Diferente de
 * `variantesTelefone` (que casa conversas), aqui um palpite errado manda a
 * mensagem para um estranho: na dúvida recusa e diz o que falta.
 */
export function normalizarDestinoWhatsApp(bruto: string): DestinoWhatsApp {
  const texto = bruto.trim();
  if (/[a-z@]/i.test(texto)) return { ok: false, erro: "Informe um número de telefone (grupos e links não são aceitos)." };
  const internacional = texto.startsWith("+") || texto.startsWith("00");
  const digitos = texto.replace(/\D/g, "").replace(/^0+/, "");

  if (!internacional || digitos.startsWith(DDI_BR)) {
    const nacional = nacionalBr(digitos);
    // Com "+55" o DDI já foi dito: 10/11 dígitos aqui seriam DDD 55, não um número completo.
    if (nacional && !(internacional && digitos.length <= NACIONAL_COM_NONO)) {
      return { ok: true, e164: `+${DDI_BR}${nacional}`, exibicao: exibirBr(nacional) };
    }
    if (digitos.length < NACIONAL_SEM_NONO) return { ok: false, erro: "Número incompleto: informe o DDD e o número." };
    return {
      ok: false,
      erro: "Número não reconhecido. No Brasil, use DDD + número; de fora do Brasil, comece com + e o código do país.",
    };
  }

  if (digitos.length < MIN_DIGITOS_E164 || digitos.length > MAX_DIGITOS) {
    return { ok: false, erro: "Número internacional inválido: use + código do país + número." };
  }
  // "+71 99999-8888": celular BR com "+" e sem o 55 (incidente 23/08/2026) iria para outro país.
  const pareceBrSemDdi =
    digitos.length === NACIONAL_COM_NONO && ehNacionalBr(digitos) && !DDI_COM_CARA_DE_DDD.has(digitos.slice(0, 2));
  if (pareceBrSemDdi) {
    return { ok: false, erro: "Esse número parece do Brasil sem o código 55. Escreva +55 e o DDD, ou só o DDD e o número, sem o +." };
  }
  return { ok: true, e164: `+${digitos}`, exibicao: `+${digitos}` };
}
