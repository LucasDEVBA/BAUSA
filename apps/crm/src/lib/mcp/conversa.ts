import { phoneKey } from "@/lib/whatsapp-lead-lookup";

import { type ContextoMcp } from "./auth";
import { classificarConversa, type AvisoEntrega, type MensagemConversa } from "./situacao-mensagem";
import { variantesTelefone } from "./telefone";

// ════════════════════════════════════════════════════════════════════════
// Leitura de UMA conversa 1:1 do espelho, com a situação de cada envio.
// Usada pelos dois conectores do Claude: `conversa_whatsapp` (consulta) e
// `acompanhar_conversa` (tela que abre depois do /easy-whatsapp). Só leitura,
// com o token do usuário (RLS). LANÇA em erro: conversa vazia por falha de
// leitura pareceria "ninguém respondeu".
// ════════════════════════════════════════════════════════════════════════

type Cliente = ContextoMcp["supabase"];

/** `inativos`: nenhum aviso até hoje (webhook de status desligado na Z-API ou migration pendente). */
export type EstadoAvisos = "ativos" | "inativos" | "indisponiveis";

export interface AvisosEntrega {
  estado: EstadoAvisos;
  desde: string | null;
  porMensagem: Map<string, AvisoEntrega>;
}

const TABELA_AVISOS = "whatsapp_status_entrega";
/** Tabela ainda não criada (Engine no ar antes da migration): igual a "sem avisos". */
const TABELA_AUSENTE = new Set(["42P01", "PGRST205"]);

/** Avisos de entrega/leitura das mensagens. Nunca lança: é complemento da conversa. */
export async function lerAvisosEntrega(supabase: Cliente, messageIds: readonly string[]): Promise<AvisosEntrega> {
  const semAvisos = (estado: EstadoAvisos): AvisosEntrega => ({ estado, desde: null, porMensagem: new Map() });
  const ids = [...new Set(messageIds.filter(Boolean))];
  const [primeiro, linhas] = await Promise.all([
    supabase.from(TABELA_AVISOS).select("created_at").order("created_at", { ascending: true }).limit(1),
    ids.length > 0
      ? supabase.from(TABELA_AVISOS).select("message_id, entregue_em, lida_em").in("message_id", ids)
      : Promise.resolve({ data: [], error: null }),
  ]);
  const erro = primeiro.error ?? linhas.error;
  if (erro) {
    if (TABELA_AUSENTE.has(erro.code ?? "")) return semAvisos("inativos");
    console.error({ level: "warn", action: "mcp_avisos_entrega", code: erro.code ?? null, message: erro.message });
    return semAvisos("indisponiveis");
  }
  const desde = ((primeiro.data ?? []) as { created_at: string }[])[0]?.created_at ?? null;
  if (!desde) return semAvisos("inativos");
  const porMensagem = new Map(
    ((linhas.data ?? []) as { message_id: string; entregue_em: string | null; lida_em: string | null }[]).map((l) => [
      l.message_id,
      { entregueEm: l.entregue_em, lidaEm: l.lida_em },
    ]),
  );
  return { estado: "ativos", desde, porMensagem };
}

interface LinhaEspelho {
  message_id: string;
  phone: string;
  from_me: boolean | null;
  texto: string | null;
  tipo: string | null;
  momment: string | null;
  created_at: string | null;
  sender_name: string | null;
}

/** Mesmo número com ou sem 55 e 9º dígito = mesma chave. LID e número curto ficam como vieram. */
const chaveNumero = (phone: string): string => phoneKey(phone) || phone;

export interface DonosDosNumeros {
  responsavel: string | null;
  atleta: string | null;
}

/** De quem é cada número, só quando a conversa junta mais de um. */
function rotuloNumero(numero: string, donos: DonosDosNumeros | undefined): string {
  if (donos?.responsavel && phoneKey(donos.responsavel) === numero) return "responsável";
  if (donos?.atleta && phoneKey(donos.atleta) === numero) return "atleta";
  return `…${numero.slice(-4)}`;
}

/** Conversa pronta para a tela e para o modelo: mensagens com situação + o caminho do último envio. */
export async function lerConversa(supabase: Cliente, telefones: readonly string[], limite: number, donos?: DonosDosNumeros) {
  const { data, error } = await supabase
    .from("whatsapp_mensagens")
    .select("message_id, phone, from_me, texto, tipo, momment, created_at, sender_name")
    .in("phone", [...telefones])
    .eq("is_grupo", false)
    .order("momment", { ascending: false, nullsFirst: false })
    .limit(limite);
  if (error) throw new Error(error.message);
  const linhas = ((data ?? []) as LinhaEspelho[]).reverse();
  const mensagens: MensagemConversa[] = linhas.map((l) => ({
    messageId: l.message_id,
    numero: chaveNumero(l.phone ?? ""),
    daEquipe: l.from_me === true,
    em: l.momment ?? l.created_at ?? null,
  }));
  const avisos = await lerAvisosEntrega(supabase, mensagens.filter((m) => m.daEquipe).map((m) => m.messageId));
  const { situacoes, ultimoEnvio } = classificarConversa(mensagens, avisos.porMensagem, avisos.desde);
  const variosNumeros = new Set(mensagens.map((m) => m.numero)).size > 1;
  return {
    nomeWhatsapp: linhas.findLast((l) => l.from_me !== true && l.sender_name)?.sender_name ?? null,
    dados: {
      ultimo_envio: ultimoEnvio,
      esperando_resposta_da_equipe: mensagens.length > 0 && !mensagens[mensagens.length - 1].daEquipe,
      avisos_entrega: avisos.estado,
      consultado_em: new Date().toISOString(),
      mensagens: linhas.map((l, i) => ({
        de: l.from_me ? "equipe" : "familia",
        texto: l.texto,
        tipo: l.tipo,
        em: mensagens[i].em,
        ...(situacoes[i] ? { situacao: situacoes[i] } : {}),
        ...(variosNumeros ? { numero: rotuloNumero(mensagens[i].numero, donos) } : {}),
      })),
    },
  };
}

export interface LeadDoTelefone {
  id: string;
  athlete_name: string | null;
  guardian_name: string | null;
  guardian_whatsapp: string | null;
  athlete_whatsapp: string | null;
}

const FINAL_DO_NUMERO = 8;
const CANDIDATOS_MAX = 20;

/** Lead dono do telefone (cadastro mais recente). A busca é pelo final; quem decide é o número inteiro com DDD. */
export async function leadDoTelefone(supabase: Cliente, phone: string): Promise<LeadDoTelefone | null> {
  const chave = phoneKey(phone);
  if (!chave) return null;
  const { data, error } = await supabase
    .from("vw_cadastros_situacao")
    .select("id, athlete_name, guardian_name, guardian_whatsapp, athlete_whatsapp")
    .like("busca_telefone", `%${chave.slice(-FINAL_DO_NUMERO)}%`)
    .order("submitted_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(CANDIDATOS_MAX);
  if (error) throw new Error(`cadastro do telefone: ${error.message}`);
  return (
    ((data ?? []) as LeadDoTelefone[]).find((l) => [l.guardian_whatsapp, l.athlete_whatsapp].some((t) => phoneKey(t) === chave)) ?? null
  );
}

/** Telefone de uma conversa da caixa, pelo id da última mensagem dela (o número inteiro não sai do Engine). */
export async function telefoneDaConversa(supabase: Cliente, conversaId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from("whatsapp_mensagens")
    .select("phone")
    .eq("id", conversaId)
    .eq("is_grupo", false)
    .maybeSingle();
  if (error) throw new Error(`conversa: ${error.message}`);
  return (data as { phone?: string } | null)?.phone ?? null;
}

/** Todas as grafias do número no espelho; LID ou número curto demais ficam como vieram. */
export function grafiasDoTelefone(phone: string): string[] {
  const variantes = variantesTelefone(phone);
  return variantes.length > 0 ? variantes : [phone];
}
