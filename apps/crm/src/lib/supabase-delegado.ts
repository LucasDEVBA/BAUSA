import { AsyncLocalStorage } from "node:async_hooks";

import type { SupabaseClient } from "@supabase/supabase-js";

// ════════════════════════════════════════════════════════════════════════
// Client Supabase DELEGADO — só para o conector do Claude (/api/mcp).
//
// As telas do Engine leem/gravam pelo `createServerSupabaseClient()`, que
// monta o client a partir dos COOKIES da sessão do navegador. O conector não
// tem cookie: chega com um Bearer do OAuth. Para reaproveitar as MESMAS
// server actions e consultas (sem reescrever regra de negócio), o /api/mcp
// roda o código dentro de `rodarComClienteDelegado(client, fn)` e o
// `createServerSupabaseClient()` devolve esse client enquanto durar `fn`.
//
// Fora desse escopo o armazém está vazio e NADA muda nas telas: o
// `createServerSupabaseClient()` segue o caminho dos cookies de sempre.
// AsyncLocalStorage isola por requisição (não vaza entre usuários).
// ════════════════════════════════════════════════════════════════════════

const armazem = new AsyncLocalStorage<SupabaseClient>();

/** Client delegado ativo nesta cadeia assíncrona (ou undefined = fluxo normal por cookies). */
export function clienteDelegadoAtivo(): SupabaseClient | undefined {
  return armazem.getStore();
}

/** Executa `fn` com `createServerSupabaseClient()` devolvendo `cliente`. */
export function rodarComClienteDelegado<T>(cliente: SupabaseClient, fn: () => Promise<T>): Promise<T> {
  return armazem.run(cliente, fn);
}
