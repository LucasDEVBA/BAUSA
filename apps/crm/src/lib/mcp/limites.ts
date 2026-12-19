// Limites das ações pelo conector do Claude. Ficam fora de acoes.ts para a
// tela de consentimento mostrar os MESMOS números que a trava aplica, sem
// importar o módulo de ações (server actions, cliente admin) no texto.
export const LIMITE_ACOES_HORA = 120;
export const LIMITE_ENVIOS_HORA = 30;
export const JANELA_DUPLICATA_MS = 2 * 60_000;
