import { createClient } from "@supabase/supabase-js";

import { createAdminClient, hasServiceKey } from "@/lib/supabase-admin";
import { rodarComClienteDelegado } from "@/lib/supabase-delegado";

// ════════════════════════════════════════════════════════════════════════
// Sessão delegada — executa uma AÇÃO do Engine em nome do usuário do Claude.
//
// O token do conector é SOMENTE LEITURA no banco (policy RESTRICTIVE por
// client_id, migration 20261117193521) e continua assim. Para um clique na
// tela do Claude (aprovar lead, mandar WhatsApp…) o servidor emite uma sessão
// NORMAL e curta do MESMO usuário (link mágico gerado e verificado no próprio
// servidor — nenhum e-mail sai), roda a server action de sempre com ela
// (mesmas regras, RLS, auditoria com auth.uid()) e revoga a sessão no fim.
// O token dessa sessão nunca sai do servidor.
//
// Só é chamada depois de: token OAuth válido + papel CEO/CTO ativo (auth.ts),
// token da tela válido e registro de idempotência gravado (acoes.ts).
// ════════════════════════════════════════════════════════════════════════

export class SessaoDelegadaErro extends Error {
  constructor(mensagem: string) {
    super(mensagem);
    this.name = "SessaoDelegadaErro";
  }
}

function clienteAnonimo() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !anonKey) throw new SessaoDelegadaErro("Supabase não configurado no ambiente do Engine.");
  return createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

type ClienteAnonimo = ReturnType<typeof clienteAnonimo>;
type Sessao = { cliente: ClienteAnonimo; accessToken: string };

// O link mágico de um usuário é ÚNICO por vez: dois cliques simultâneos
// sobrescrevem o link um do outro e o 1º verifyOtp falha. Uma 2ª tentativa
// (link novo) resolve sem o usuário precisar clicar de novo.
const TENTATIVAS_SESSAO = 2;

async function abrirSessao(admin: ReturnType<typeof createAdminClient>, usuarioId: string, email: string): Promise<Sessao | null> {
  const link = await admin.auth.admin.generateLink({ type: "magiclink", email });
  const hash = link.data.properties?.hashed_token;
  // Defesa: o link TEM de ser do mesmo usuário (magiclink cria conta se o e-mail não existir).
  if (link.error || !hash || link.data.user?.id !== usuarioId) {
    console.warn({ level: "warn", action: "mcp_sessao_delegada_link", usuarioId, message: link.error?.message ?? "link inválido" });
    return null;
  }
  const cliente = clienteAnonimo();
  const verificado = await cliente.auth.verifyOtp({ token_hash: hash, type: "magiclink" });
  const sessao = verificado.data.session;
  if (verificado.error || !sessao || verificado.data.user?.id !== usuarioId) {
    console.warn({ level: "warn", action: "mcp_sessao_delegada_verificar", usuarioId, message: verificado.error?.message ?? "sessão inválida" });
    return null;
  }
  return { cliente, accessToken: sessao.access_token };
}

/** Roda `fn` com `createServerSupabaseClient()` = sessão normal e curta do usuário. */
export async function executarComoUsuario<T>(usuarioId: string, fn: () => Promise<T>): Promise<T> {
  if (!hasServiceKey()) throw new SessaoDelegadaErro("Ações indisponíveis: SUPABASE_SERVICE_KEY ausente no Engine.");
  const admin = createAdminClient();

  const usuario = await admin.auth.admin.getUserById(usuarioId);
  const email = usuario.data.user?.email;
  if (usuario.error || !email) throw new SessaoDelegadaErro("Usuário do conector não encontrado.");

  let aberta: Sessao | null = null;
  for (let tentativa = 0; tentativa < TENTATIVAS_SESSAO && !aberta; tentativa += 1) {
    aberta = await abrirSessao(admin, usuarioId, email);
  }
  if (!aberta) throw new SessaoDelegadaErro("Não foi possível abrir a sessão da ação.");
  const { cliente, accessToken } = aberta;

  try {
    return await rodarComClienteDelegado(cliente, fn);
  } finally {
    // Revoga a sessão emitida só para esta ação (o refresh token morre aqui).
    const saida = await admin.auth.admin.signOut(accessToken, "local");
    if (saida.error) {
      console.error({ level: "error", action: "mcp_sessao_delegada_revogar", usuarioId, message: saida.error.message });
    }
  }
}
