"use server";

import { revalidatePath } from "next/cache";

import { getUserPapel } from "@/lib/auth";
import {
  CHATBOT_CHAVE,
  CHATBOT_GATILHO,
  chatbotConfigSchema,
  type ChatbotConfig,
} from "@/lib/chatbot-boas-vindas-shared";
import { createAuditedSupabaseClient } from "@/lib/supabase-audit";

// ════════════════════════════════════════════════════════════════════════
// Chatbot de boas-vindas — liga/desliga pelo CEO (aba Automações → Chatbot).
//
// O motor (fluxo-engine) só conversa com alguém se as DUAS travas estiverem
// ligadas: `fluxos.ativo` da linha do bot E `chatbot_boas_vindas.modo`. Esta
// action mexe nas duas, numa ordem que nunca deixa o bot "meio ligado" por
// engano: para DESLIGAR derruba a linha primeiro (o motor relê as travas a
// cada 1 min, então o bot para em até 1 minuto); para
// LIGAR grava a config primeiro e só então liga a linha. Se o segundo passo
// falhar, sobra uma trava desligada — ou seja, bot desligado.
// ════════════════════════════════════════════════════════════════════════

type Resultado = { success: true } | { success: false; error: string };

export async function salvarChatbotBoasVindas(input: unknown): Promise<Resultado> {
  const papel = await getUserPapel();
  if (papel !== "ceo") return { success: false, error: "Apenas o CEO pode ligar ou desligar o chatbot." };

  const parsed = chatbotConfigSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  const config: ChatbotConfig = parsed.data;

  // "Em teste" sem número de teste seria ligado que não fala com ninguém —
  // o painel mentiria.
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
        .eq("gatilho", CHATBOT_GATILHO)
        .is("deleted_at", null)
        .select("id");
      if (error) return error.message;
      if (!data || data.length === 0) return "O chatbot ainda não existe neste ambiente (migration pendente).";
      return null;
    };
    const gravarConfig = async (): Promise<string | null> => {
      const { error } = await supabase
        .from("configuracoes_sistema")
        .upsert({ chave: CHATBOT_CHAVE, valor: config }, { onConflict: "chave" });
      return error ? error.message : null;
    };

    const passos = ligar ? [gravarConfig, () => marcarLinha(true)] : [() => marcarLinha(false), gravarConfig];
    for (const passo of passos) {
      const erro = await passo();
      if (erro) {
        console.error({ level: "error", action: "salvar_chatbot_boas_vindas", modo: config.modo, error: erro });
        return { success: false, error: erro };
      }
    }

    console.log({
      level: "info",
      action: "salvar_chatbot_boas_vindas",
      modo: config.modo,
      testadores: config.testadores.length,
      opcoes_clicaveis: config.opcoes_clicaveis,
    });
    revalidatePath("/automacoes");
    return { success: true };
  } catch (err) {
    console.error({ level: "error", action: "salvar_chatbot_boas_vindas", error: String(err) });
    return { success: false, error: "Erro inesperado ao salvar o chatbot." };
  }
}
