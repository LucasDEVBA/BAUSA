// Limites das ações pelo conector do Claude. Ficam fora de acoes.ts para a
// tela de consentimento mostrar os MESMOS números que a trava aplica, sem
// importar o módulo de ações (server actions, cliente admin) no texto.
export const LIMITE_ACOES_HORA = 120;
export const LIMITE_ENVIOS_HORA = 30;
/** Contatos fora do cadastro (conector de envio): quem nunca falou com a empresa denuncia mais → risco de bloqueio do número. */
export const LIMITE_ENVIOS_AVULSOS_HORA = 15;
export const JANELA_DUPLICATA_MS = 2 * 60_000;
