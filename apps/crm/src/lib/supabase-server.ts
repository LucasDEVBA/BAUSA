import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

import { clienteDelegadoAtivo } from "./supabase-delegado";

type CookieStore = Awaited<ReturnType<typeof cookies>>;

function criarClientePorCookies(cookieStore: CookieStore) {
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options),
            );
          } catch {
            // Silently ignore in Server Components (read-only)
          }
        },
      },
    },
  );
}

export async function createServerSupabaseClient(): Promise<ReturnType<typeof criarClientePorCookies>> {
  // Conector do Claude (/api/mcp): sem cookie — usa o client do escopo
  // delegado. Fora dele (todas as telas) o armazém está vazio: caminho normal.
  const delegado = clienteDelegadoAtivo();
  if (delegado) return delegado as unknown as ReturnType<typeof criarClientePorCookies>;

  return criarClientePorCookies(await cookies());
}
