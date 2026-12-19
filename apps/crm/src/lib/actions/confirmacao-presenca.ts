"use server";

import { revalidatePath } from "next/cache";

import { getUserPapel } from "@/lib/auth";
import {
  PRESENCA_CHAVE,
  PRESENCA_GATILHO,
  presencaConfigSchema,
  type PresencaConfig,
} from "@/lib/confirmacao-presenca-shared";
import { createAuditedSupabaseClient } from "@/lib/supabase-audit";

// ════════════════════════════════════════════════════════════════════════
// Confirmação de presença da reunião — liga/desliga pelo CEO (aba Chatbot).
//
// O motor (fluxo-engine) só manda mensagem se as DUAS travas estiverem
// ligadas: `fluxos.ativo` da linha 'confirmacao_presenca' E
// `confirmacao_presenca.modo`. Mesma ordem do chatbot de boas-vindas: para
// DESLIGAR derruba a linha primeiro; para LIGAR grava a config primeiro e só
// então liga a linha. Falhou no meio = sobra uma trava desligada = desligado.
// ════════════════════════════════════════════════════════════════════════

type Resultado = { success: true } | { success: false; error: string };

export async function salvarConfirmacaoPresenca(input: unknown): Promise<Resultado> {
  const papel = await getUserPapel();
  if (papel !== "ceo") return { success: false, error: "Apenas o CEO pode ligar ou desligar a confirmação de presença." };

  const parsed = presencaConfigSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  const config: PresencaConfig = parsed.data;

  // "Em teste" sem número de teste seria ligado que não fala com ninguém.
  if (config.modo === "teste" && config.testadores.length === 0) {
    return { success: false, error: "Informe ao menos um número de teste — ou mantenha desligado." };
  }

  try {
    const supabase = await createAuditedSupabaseClient();
    const ligar = config.modo !== "desligado";

    const marcarLinha = async (ativo: boolean): Promise<string | null> => {
      const { data, error } = await supabase
        .from("fluxos")
        .update({ ativo })
        .eq("gatilho", PRESENCA_GATILHO)
        .is("deleted_at", null)
        .select("id");
      if (error) return error.message;
      if (!data || data.length === 0) return "A confirmação de presença ainda não existe neste ambiente (migration pendente).";
      return null;
    };
    const gravarConfig = async (): Promise<string | null> => {
      const { error } = await supabase
        .from("configuracoes_sistema")
        .upsert({ chave: PRESENCA_CHAVE, valor: config }, { onConflict: "chave" });
      return error ? error.message : null;
    };

    const passos = ligar ? [gravarConfig, () => marcarLinha(true)] : [() => marcarLinha(false), gravarConfig];
    for (const passo of passos) {
      const erro = await passo();
      if (erro) {
        console.error({ level: "error", action: "salvar_confirmacao_presenca", modo: config.modo, error: erro });
        return { success: false, error: erro };
      }
    }

    console.log({
      level: "info",
      action: "salvar_confirmacao_presenca",
      modo: config.modo,
      testadores: config.testadores.length,
      teste_acelerado: config.teste_acelerado,
    });
    revalidatePath("/automacoes");
    return { success: true };
  } catch (err) {
    console.error({ level: "error", action: "salvar_confirmacao_presenca", error: String(err) });
    return { success: false, error: "Erro inesperado ao salvar a confirmação de presença." };
  }
}
