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
