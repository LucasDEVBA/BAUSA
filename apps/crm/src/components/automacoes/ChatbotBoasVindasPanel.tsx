"use client";

import { Fragment, useMemo, useState, useTransition, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  ClipboardList,
  Copy,
  Hand,
  Link2,
  List,
  MessageCircle,
  MousePointerClick,
  Power,
  ShieldCheck,
  UserCheck,
  Users,
} from "lucide-react";
import { toast } from "sonner";

import { Badge, Button, Card, EmptyState, Input, StatCard, useConfirm } from "@/components/ui";
import { salvarChatbotBoasVindas } from "@/lib/actions/chatbot-boas-vindas";
import {
  BANDEIRA_IDIOMA,
  IDIOMAS_CHATBOT,
  MODOS_CHATBOT,
  ROTULO_IDIOMA,
  ROTULO_MODO,
  ROTULO_ORIGEM,
  ROTULO_PERFIL,
  descreverConversa,
  linksDeEntrada,
  modoEfetivo,
  roteiroDoIdioma,
  type ChatbotPainel,
  type ConversaChatbot,
  type IdiomaChatbot,
  type ModoChatbot,
} from "@/lib/chatbot-boas-vindas-shared";
import { cn } from "@/lib/utils";

const DESCRICAO_MODO: Record<ModoChatbot, string> = {
  desligado: "O bot não responde ninguém. Nada é enviado.",
  teste: "Só os números de teste conversam com o bot — ideal para você experimentar o fluxo inteiro.",
  global: "Todo contato novo que escrever no WhatsApp e ainda não for lead recebe as boas-vindas.",
};

const TOM_MODO: Record<ModoChatbot, "neutral" | "orange" | "green"> = {
  desligado: "neutral",
  teste: "orange",
  global: "green",
};

const dataCurta = (iso: string) =>
  new Date(iso).toLocaleString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });

const pct = (parte: number, total: number) => (total > 0 ? `${Math.round((parte / total) * 100)}%` : "—");

/** *negrito* do WhatsApp → <strong> (o resto do texto sai como está). */
function TextoWhatsapp({ texto }: { texto: string }) {
  const partes = texto.split(/(\*[^*\n]+\*)/g);
  return (
    <>
      {partes.map((p, i) =>
        /^\*[^*\n]+\*$/.test(p) ? <strong key={i}>{p.slice(1, -1)}</strong> : <Fragment key={i}>{p}</Fragment>,
      )}
    </>
  );
}

export function ChatbotBoasVindasPanel({ painel }: { painel: ChatbotPainel }) {
  if (painel.erro) {
    return (
      <Card className="p-4">
        <p className="flex items-center gap-2 text-sm text-sys-red">
          <AlertTriangle className="h-4 w-4" aria-hidden />
          {painel.erro} Recarregue a página em instantes.
        </p>
      </Card>
    );
  }
  if (!painel.disponivel) {
    return (
      <EmptyState
        icon={Bot}
        title="Chatbot ainda não instalado neste ambiente"
        description="A migration do chatbot de boas-vindas ainda não foi aplicada aqui. Assim que for, o controle aparece nesta aba."
      />
    );
  }

  return (
    <div className="space-y-4">
      <ControleCard painel={painel} />
      <FunilCard painel={painel} />
      <ConversasCard conversas={painel.conversas} />
      <LinksCard numero={painel.config.numero_whatsapp} />
      <RoteiroCard clicaveis={painel.config.opcoes_clicaveis} />
    </div>
  );
}

// ─── Liga / desliga ──────────────────────────────────────────────────────
function ControleCard({ painel }: { painel: ChatbotPainel }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [pending, startTransition] = useTransition();
  const atual = modoEfetivo(painel.ativo, painel.config);
  const [modo, setModo] = useState<ModoChatbot>(atual);
  const [testadores, setTestadores] = useState(painel.config.testadores.join(", "));
  const [acelerado, setAcelerado] = useState(painel.config.teste_acelerado);
  const [clicaveis, setClicaveis] = useState(painel.config.opcoes_clicaveis);
  const [numero, setNumero] = useState(painel.config.numero_whatsapp ?? "");

  const sujo =
    modo !== atual ||
    testadores !== painel.config.testadores.join(", ") ||
    acelerado !== painel.config.teste_acelerado ||
    clicaveis !== painel.config.opcoes_clicaveis ||
    numero !== (painel.config.numero_whatsapp ?? "");

  const salvar = async () => {
    if (modo === "global" && atual !== "global") {
      const ok = await confirm({
        title: "Ligar o chatbot para todos?",
        description:
          "A partir de agora, todo contato novo que escrever no WhatsApp (e ainda não for lead) recebe as boas-vindas automaticamente. Antes, desligue a saudação automática do WhatsApp Business, senão a pessoa recebe duas.",
        confirmLabel: "Ligar para todos",
      });
      if (!ok) return;
    }
    startTransition(async () => {
      const r = await salvarChatbotBoasVindas({
        modo,
        testadores: testadores.split(/[,\n;]/).map((t) => t.trim()).filter(Boolean),
        teste_acelerado: acelerado,
        opcoes_clicaveis: clicaveis,
        numero_whatsapp: numero.trim(),
      });
      if (!r.success) {
        toast.error(r.error);
        return;
      }
      toast.success(
        modo === "desligado" ? "Chatbot desligado — para de responder em até 1 minuto" : `Chatbot: ${ROTULO_MODO[modo].toLowerCase()}`,
      );
      router.refresh();
    });
  };

  const ligado = atual !== "desligado";

  return (
    <Card className={cn("space-y-3 p-4", ligado ? "border-sys-green/30" : "border-border")}>
      <div className="flex flex-wrap items-center gap-2">
        {ligado ? (
          <ShieldCheck className="h-4 w-4 text-sys-green" aria-hidden />
        ) : (
          <Power className="h-4 w-4 text-muted-foreground" aria-hidden />
        )}
        <h2 className="text-sm font-bold text-foreground">Chatbot de boas-vindas do WhatsApp</h2>
        <Badge tone={TOM_MODO[atual]} size="sm">
          {ROTULO_MODO[atual]}
        </Badge>
      </div>
      <p className="text-xs text-muted-foreground">
        Recebe quem chega pelo WhatsApp e ainda não é lead: pergunta o idioma e o perfil, manda a Avaliação Estratégica e
        lembra em 24h e 3 dias. Quem já preencheu o formulário, é família ou falou com a equipe nos últimos 30 dias
        nunca entra — e quem preenche no meio do caminho sai na hora.
      </p>

      <div role="group" aria-label="Estado do chatbot" className="flex flex-wrap gap-1.5">
        {MODOS_CHATBOT.map((m) => (
          <button
            key={m}
            type="button"
            onClick={() => setModo(m)}
            aria-pressed={modo === m}
            className={cn(
              "min-h-9 rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors",
              modo === m
                ? "border-primary/30 bg-primary/10 text-primary"
                : "border-border bg-card text-muted-foreground hover:text-foreground",
            )}
          >
            {ROTULO_MODO[m]}
          </button>
        ))}
      </div>
      <p className="text-[11px] text-label-tertiary">{DESCRICAO_MODO[modo]}</p>

      {modo === "teste" ? (
        <div className="space-y-2 rounded-lg border border-border bg-secondary/40 p-3">
          <label className="block">
            <span className="text-xs font-semibold text-muted-foreground">Números de teste (separados por vírgula)</span>
            <Input
              value={testadores}
              onChange={(e) => setTestadores(e.target.value)}
              placeholder="Ex.: 5571999999999"
              inputMode="tel"
              className="mt-1"
            />
          </label>
          <label className="flex items-start gap-2 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={acelerado}
              onChange={(e) => setAcelerado(e.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--primary)]"
            />
            <span>
              <strong className="text-foreground">Prazos acelerados no teste</strong> — o lembrete de 24h sai em ~5 min e o
              de 3 dias em ~10 min, para ver o fluxo inteiro sem esperar.
            </span>
          </label>
          <p className="text-[11px] text-label-tertiary">
            Número de teste entra mesmo já sendo lead e pode recomeçar quando quiser: é só mandar{" "}
            <code className="rounded bg-card px-1">#reiniciar</code>.
          </p>
        </div>
      ) : null}

      {modo === "global" && atual !== "global" ? (
        <p className="flex items-start gap-1.5 rounded-lg border border-sys-orange/20 bg-sys-orange/10 p-2.5 text-[11px] text-sys-orange">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          Ligado para todos, o bot responde automaticamente todo contato novo. Desligue a saudação automática do WhatsApp
          Business para a pessoa não receber duas boas-vindas.
        </p>
      ) : null}

      <label className="flex items-start gap-2 text-xs text-muted-foreground">
        <input
          type="checkbox"
          checked={clicaveis}
          onChange={(e) => setClicaveis(e.target.checked)}
          className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--primary)]"
        />
        <span>
          <strong className="text-foreground">Opções clicáveis</strong> — as perguntas chegam com um botão que abre a lista
          de opções, e a pessoa escolhe com um toque. Os números continuam no texto: se a lista não aparecer no celular dela,
          é só responder com o número. Se o WhatsApp mudar e a lista parar de funcionar, desmarque aqui.
        </span>
      </label>

      <label className="block max-w-sm">
        <span className="text-xs font-semibold text-muted-foreground">Número do WhatsApp onde o bot atende</span>
        <Input
          value={numero}
          onChange={(e) => setNumero(e.target.value)}
          placeholder="DDI + DDD + número"
          inputMode="tel"
          className="mt-1"
        />
        <span className="mt-1 block text-[11px] text-label-tertiary">
          O número conectado à Z-API. Só serve para montar os links de entrada abaixo.
        </span>
      </label>

      <Button onClick={salvar} disabled={pending || !sujo}>
        {pending ? "Salvando…" : "Salvar"}
      </Button>
    </Card>
  );
}

// ─── Funil ───────────────────────────────────────────────────────────────
function FunilCard({ painel }: { painel: ChatbotPainel }) {
  const f = painel.funil;
  const linhaPequena: Array<[string, number]> = [
    ["Pediram atendimento", f.pediramAtendimento],
    ["Disseram “agora não”", f.agoraNao],
    ["Pararam de responder", f.semResposta],
    ["Pediram para sair", f.sairam],
  ];
  return (
    <section aria-labelledby="chatbot-funil" className="space-y-2">
      <h2 id="chatbot-funil" className="text-sm font-bold text-foreground">
        Resultado dos últimos {painel.periodoDias} dias
      </h2>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <StatCard label="Entraram no bot" value={f.entraram} icon={Users} accent="blue" />
        <StatCard
          label="Escolheram o perfil"
          value={f.escolheramPerfil}
          context={pct(f.escolheramPerfil, f.entraram)}
          icon={MessageCircle}
          accent="brand"
        />
        <StatCard
          label="Clicaram no link"
          value={f.clicaram}
          context={pct(f.clicaram, f.escolheramPerfil)}
          icon={MousePointerClick}
          accent="purple"
        />
        <StatCard
          label="Preencheram a avaliação"
          value={f.preencheram}
          context={pct(f.preencheram, f.entraram)}
          icon={ClipboardList}
          accent="green"
        />
        <StatCard
          label="Aprovados"
          value={f.aprovados}
          context={pct(f.aprovados, f.preencheram)}
          icon={UserCheck}
          accent="burgundy"
          className="col-span-2 md:col-span-1"
        />
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
        {linhaPequena.map(([rotulo, n]) => (
          <span key={rotulo}>
            {rotulo}: <strong className="tabular-nums text-foreground">{n}</strong>
          </span>
        ))}
      </div>
      {f.entraram > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {IDIOMAS_CHATBOT.map((i) => (
            <Badge key={i} tone="neutral" size="sm">
              {BANDEIRA_IDIOMA[i]} {ROTULO_IDIOMA[i]}: {f.porIdioma[i]}
            </Badge>
          ))}
          {(Object.keys(f.porOrigem) as Array<keyof typeof f.porOrigem>).map((o) => (
            <Badge key={o} tone="neutral" size="sm">
              {ROTULO_ORIGEM[o]}: {f.porOrigem[o]}
            </Badge>
          ))}
        </div>
      ) : null}
    </section>
  );
}

// ─── Conversas ───────────────────────────────────────────────────────────
function ConversasCard({ conversas }: { conversas: ConversaChatbot[] }) {
  const precisam = conversas.filter((c) => c.status === "handoff");
  return (
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-bold text-foreground">Conversas recentes</h2>
        <Link href="/whatsapp" className="text-xs font-semibold text-primary hover:underline">
          Abrir o WhatsApp do Engine
        </Link>
      </div>
      {precisam.length > 0 ? (
        <p className="flex items-start gap-1.5 rounded-lg border border-sys-orange/20 bg-sys-orange/10 p-2.5 text-[11px] text-sys-orange">
          <Hand className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          {precisam.length === 1 ? "1 pessoa pediu" : `${precisam.length} pessoas pediram`} atendimento da equipe — o bot
          parou de responder e avisou você.
        </p>
      ) : null}
      {conversas.length === 0 ? (
        <p className="text-xs text-muted-foreground">Nenhuma conversa ainda. Quando o bot estiver ligado, elas aparecem aqui.</p>
      ) : (
        <ul className="divide-y divide-border">
          {conversas.map((c) => {
            const d = descreverConversa(c);
            return (
              <li key={c.id} className="flex flex-col gap-1 py-2 sm:flex-row sm:items-center sm:gap-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-foreground">
                    {c.nome || `+${c.telefone}`}
                    {c.teste ? (
                      <Badge tone="purple" size="sm" className="ml-1.5 align-middle">
                        teste
                      </Badge>
                    ) : null}
                  </p>
                  <p className="truncate text-[11px] text-muted-foreground">
                    {c.nome ? `+${c.telefone} · ` : ""}
                    {c.idioma ? `${BANDEIRA_IDIOMA[c.idioma]} ` : ""}
                    {c.perfil ? `${ROTULO_PERFIL[c.perfil]} · ` : ""}
                    {ROTULO_ORIGEM[c.origem ?? "espontaneo"]}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge tone={d.tom} size="sm">
                    {d.tom === "green" ? <CheckCircle2 className="h-3 w-3" aria-hidden /> : null}
                    {d.rotulo}
                  </Badge>
                  <time
                    dateTime={c.iniciadaEm}
                    className="shrink-0 text-[11px] tabular-nums text-label-tertiary sm:w-24 sm:text-right"
                  >
                    {dataCurta(c.iniciadaEm)}
                  </time>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

// ─── Links de entrada ────────────────────────────────────────────────────
function LinksCard({ numero }: { numero: string | undefined }) {
  const links = useMemo(() => linksDeEntrada(numero), [numero]);
  const temNumero = links.some((l) => l.url);
  const copiar = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Link copiado");
    } catch {
      toast.error("Não consegui copiar — selecione e copie o link manualmente.");
    }
  };
  return (
    <Card className="space-y-3 p-4">
      <div className="flex items-center gap-2">
        <Link2 className="h-4 w-4 text-primary" aria-hidden />
        <h2 className="text-sm font-bold text-foreground">Links de entrada</h2>
      </div>
      <p className="text-xs text-muted-foreground">
        Use estes links no Instagram, no site e nos anúncios. A mensagem pronta já diz ao bot o idioma da pessoa e de
        onde ela veio — é assim que o resultado aparece separado por origem.
      </p>
      {!temNumero ? (
        <p className="text-[11px] text-label-tertiary">
          Informe acima o número do WhatsApp onde o bot atende para gerar os links.
        </p>
      ) : (
        <div className="grid gap-2 md:grid-cols-3">
          {links.map((l) => (
            <div key={`${l.origem}-${l.idioma}`} className="flex items-start gap-2 rounded-lg border border-border p-2.5">
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-foreground">
                  {ROTULO_ORIGEM[l.origem]} · {BANDEIRA_IDIOMA[l.idioma]} {ROTULO_IDIOMA[l.idioma]}
                </p>
                <p className="mt-0.5 line-clamp-2 text-[11px] text-muted-foreground">“{l.texto}”</p>
              </div>
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Copiar link ${ROTULO_ORIGEM[l.origem]} em ${ROTULO_IDIOMA[l.idioma]}`}
                onClick={() => l.url && copiar(l.url)}
              >
                <Copy />
              </Button>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

// ─── Roteiro (somente leitura) ───────────────────────────────────────────
function RoteiroCard({ clicaveis }: { clicaveis: boolean }) {
  const [idioma, setIdioma] = useState<IdiomaChatbot>("pt");
  const roteiro = useMemo(() => roteiroDoIdioma(idioma), [idioma]);
  return (
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-bold text-foreground">Mensagens do bot</h2>
        <div role="group" aria-label="Idioma do roteiro" className="flex gap-1">
          {IDIOMAS_CHATBOT.map((i) => (
            <button
              key={i}
              type="button"
              onClick={() => setIdioma(i)}
              aria-pressed={idioma === i}
              className={cn(
                "min-h-9 rounded-full border px-3 py-1 text-xs font-semibold transition-colors",
                idioma === i
                  ? "border-primary/30 bg-primary/10 text-primary"
                  : "border-border bg-card text-muted-foreground hover:text-foreground",
              )}
            >
              {BANDEIRA_IDIOMA[i]} {ROTULO_IDIOMA[i]}
            </button>
          ))}
        </div>
      </div>
      <p className="text-[11px] text-label-tertiary">
        Textos validados no quadro do fluxo. Para mudar alguma mensagem, peça a alteração — ela passa pelos testes antes
        de ir ao ar.
      </p>
      <ol className="grid gap-3 lg:grid-cols-2">
        {roteiro.map((m) => (
          <li key={m.codigo} className="space-y-1.5">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <Badge tone="brand" size="sm">
                {m.codigo}
              </Badge>
              <span className="text-[11px] text-muted-foreground">{m.quando}</span>
            </div>
            <Bolha>
              <p className="whitespace-pre-wrap break-words text-[13px] leading-snug text-foreground">
                <TextoWhatsapp texto={m.texto} />
              </p>
              {m.card ? (
                <div className="mt-2 rounded-md border border-border bg-card/80 p-2">
                  <p className="text-xs font-semibold text-foreground">{m.card.titulo}</p>
                  <p className="text-[11px] text-muted-foreground">{m.card.descricao}</p>
                </div>
              ) : null}
              {clicaveis && m.lista ? (
                <p className="mt-2 flex items-center justify-center gap-1.5 border-t border-sys-green/20 pt-2 text-xs font-semibold text-primary">
                  <List className="h-3.5 w-3.5" aria-hidden />
                  {m.lista}
                </p>
              ) : null}
            </Bolha>
            {clicaveis && m.notaLista ? <p className="text-[11px] text-label-tertiary">{m.notaLista}</p> : null}
          </li>
        ))}
      </ol>
    </Card>
  );
}

function Bolha({ children }: { children: ReactNode }) {
  return <div className="rounded-xl rounded-tl-sm border border-sys-green/20 bg-sys-green/[0.06] p-3">{children}</div>;
}
