import type { ContextoServidor } from "./comum";
import { destinoDoCadastro } from "./telefone";

// Quem recebe a mensagem de um lead, e a forma ÚNICA de descrever um envio.
// O mesmo contato pode ser alcançado por três caminhos (quadro, /easy-whatsapp pelo nome,
// /easy-whatsapp pelo número): o anti-duplicata só vê isso comparando pelo endereço.

export type CanalEnvio = "whatsapp" | "email";

export interface ContatoLead {
  atleta: string;
  responsavel: string | null;
  /** Mesma ordem das telas: responsável primeiro, atleta se não houver. */
  whatsapp: string | null;
  whatsappDoResponsavel: boolean;
  email: string | null;
  emailDoResponsavel: boolean;
  pais: string | null;
}

export async function lerContatoLead(ctx: ContextoServidor, leadId: string): Promise<ContatoLead | { erro: string }> {
  const { data, error } = await ctx.supabase
    .from("form_submissions")
    .select("athlete_name, guardian_name, guardian_whatsapp, athlete_whatsapp, guardian_email, email, address_country")
    .eq("id", leadId)
    .is("deleted_at", null)
    .maybeSingle();
  if (error) return { erro: `Erro ao ler o cadastro: ${error.message}` };
  if (!data) return { erro: "Lead não encontrado (excluído?)." };
  return {
    atleta: data.athlete_name ?? "Atleta",
    responsavel: data.guardian_name ?? null,
    whatsapp: data.guardian_whatsapp ?? data.athlete_whatsapp ?? null,
    whatsappDoResponsavel: Boolean(data.guardian_whatsapp),
    email: data.guardian_email ?? data.email ?? null,
    emailDoResponsavel: Boolean(data.guardian_email),
    pais: data.address_country ?? null,
  };
}

/** Conteúdo registrado pelos quadros do conector principal (por lead). */
export const conteudoPorLead = (leadId: string, canal: CanalEnvio, mensagem: string, assunto?: string) => ({
  lead_id: leadId,
  canal,
  mensagem,
  assunto: assunto ?? null,
});

/** Conteúdo registrado pelo conector de envio (por endereço). */
export const conteudoPorEndereco = (canal: CanalEnvio, endereco: string, mensagem: string, assunto?: string) => ({
  canal,
  destino: endereco.toLowerCase(),
  mensagem,
  assunto: assunto ?? null,
});

/** O envio de um quadro, visto pelo endereço. Sem contato legível = nada a comparar. */
export async function equivalentesDoQuadro(
  ctx: ContextoServidor,
  leadId: string,
  canal: CanalEnvio,
  mensagem: string,
  assunto?: string,
): Promise<unknown[]> {
  const contato = await lerContatoLead(ctx, leadId);
  if ("erro" in contato) return [];
  if (canal === "email") return contato.email ? [conteudoPorEndereco("email", contato.email, mensagem, assunto)] : [];
  const destino = contato.whatsapp ? destinoDoCadastro(contato.whatsapp, contato.pais) : null;
  return destino?.ok ? [conteudoPorEndereco("whatsapp", destino.e164, mensagem)] : [];
}
