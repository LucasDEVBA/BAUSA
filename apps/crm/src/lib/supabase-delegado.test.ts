import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { clienteDelegadoAtivo, rodarComClienteDelegado } from "./supabase-delegado";

const cliente = (nome: string) => ({ nome }) as unknown as SupabaseClient;

describe("client Supabase delegado (conector do Claude)", () => {
  it("should be inert outside the connector scope, so the Engine screens keep using cookies", () => {
    expect(clienteDelegadoAtivo()).toBeUndefined();
  });

  it("should expose the delegated client only during the callback", async () => {
    const c = cliente("a");
    const visto = await rodarComClienteDelegado(c, async () => clienteDelegadoAtivo());
    expect(visto).toBe(c);
    expect(clienteDelegadoAtivo()).toBeUndefined();
  });

  it("should not leak between concurrent requests", async () => {
    const a = cliente("a");
    const b = cliente("b");
    const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const [vistoA, vistoB] = await Promise.all([
      rodarComClienteDelegado(a, async () => {
        await espera(10);
        return clienteDelegadoAtivo();
      }),
      rodarComClienteDelegado(b, async () => {
        await espera(1);
        return clienteDelegadoAtivo();
      }),
    ]);
    expect(vistoA).toBe(a);
    expect(vistoB).toBe(b);
  });
});
