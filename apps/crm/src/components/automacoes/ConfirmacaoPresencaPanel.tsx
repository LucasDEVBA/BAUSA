"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, CalendarCheck, CalendarClock, CalendarX, Power, ShieldCheck, Users } from "lucide-react";
import { toast } from "sonner";

import { Bolha, TextoWhatsapp } from "@/components/automacoes/ChatbotBoasVindasPanel";
import { Badge, Button, Card, Input, StatCard, useConfirm } from "@/components/ui";
import { salvarConfirmacaoPresenca } from "@/lib/actions/confirmacao-presenca";
import {
  IDIOMAS_PRESENCA,
  MODOS_PRESENCA,
  ROTULO_MODO_PRESENCA,
  descreverReuniao,
  modoEfetivoPresenca,
  roteiroPresenca,
  type IdiomaPresenca,
  type ModoPresenca,
  type PresencaPainel,
} from "@/lib/confirmacao-presenca-shared";
import { cn } from "@/lib/utils";

const DESCRICAO_MODO: Record<ModoPresenca, string> = {
  desligado: "Nenhuma mensagem de confirmação é enviada.",
  teste: "Só as reuniões cujo telefone da família está na lista de teste recebem as mensagens.",
  global: "Toda reunião marcada no pipeline recebe a confirmação, o 2º pedido e o link de 1h antes.",
};

const TOM_MODO: Record<ModoPresenca, "neutral" | "orange" | "green"> = {
  desligado: "neutral",
  teste: "orange",
  global: "green",
};

const ROTULO_IDIOMA: Record<IdiomaPresenca, string> = { pt: "🇧🇷 Português", en: "🇺🇸 Inglês", es: "🇪🇸 Espanhol" };

const dataReuniao = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString("pt-BR", {
        timeZone: "America/Sao_Paulo",
        weekday: "short",
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "—";

const pct = (parte: number, total: number) => (total > 0 ? `${Math.round((parte / total) * 100)}%` : "—");

export function ConfirmacaoPresencaPanel({ painel }: { painel: PresencaPainel }) {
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
  if (!painel.disponivel) return null;

  return (
    <section aria-labelledby="presenca-titulo" className="space-y-4">
      <ControlePresenca painel={painel} />
      <ResumoPresenca painel={painel} />
      <RoteiroPresenca />
    </section>
  );
}

function ControlePresenca({ painel }: { painel: PresencaPainel }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [pending, startTransition] = useTransition();
  const atual = modoEfetivoPresenca(painel.ativo, painel.config);
  const [modo, setModo] = useState<ModoPresenca>(atual);
  const [testadores, setTestadores] = useState(painel.config.testadores.join(", "));
  const [acelerado, setAcelerado] = useState(painel.config.teste_acelerado);

  const sujo =
    modo !== atual || testadores !== painel.config.testadores.join(", ") || acelerado !== painel.config.teste_acelerado;

  const salvar = async () => {
    if (modo === "global" && atual !== "global") {
      const ok = await confirm({
        title: "Ligar a confirmação de presença para todos?",
        description:
          "A partir de agora, toda família com reunião marcada recebe no WhatsApp o pedido de confirmação na véspera, o 2º pedido 3h antes (se não respondeu) e o link 1h antes. Quem pedir para remarcar tem o horário liberado na agenda.",
        confirmLabel: "Ligar para todos",
      });
      if (!ok) return;
    }
    startTransition(async () => {
      const r = await salvarConfirmacaoPresenca({
        modo,
        testadores: testadores.split(/[,\n;]/).map((t) => t.trim()).filter(Boolean),
        teste_acelerado: acelerado,
      });
      if (!r.success) {
        toast.error(r.error);
        return;
      }
      toast.success(
        modo === "desligado"
          ? "Confirmação de presença desligada — para em até 1 minuto"
          : `Confirmação de presença: ${ROTULO_MODO_PRESENCA[modo].toLowerCase()}`,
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
        <h2 id="presenca-titulo" className="text-sm font-bold text-foreground">
          Confirmação de presença da reunião
        </h2>
        <Badge tone={TOM_MODO[atual]} size="sm">
          {ROTULO_MODO_PRESENCA[atual]}
        </Badge>
      </div>
      <p className="text-xs text-muted-foreground">
        Para evitar faltas na Reunião Estratégica. Na véspera a família confirma com 1 ou pede para remarcar com 2 (o
        fluxo pergunta se é isso mesmo antes de liberar o horário). Quem não responder recebe um 2º pedido 3h antes, e
        toda reunião mantida recebe o link 1h antes. Você recebe no WhatsApp quando uma família remarca e, 1h antes, se
        alguém não confirmou. Quem agenda com menos de 24h recebe só o link de 1h antes. Envia a qualquer hora.
      </p>

      <div role="group" aria-label="Estado da confirmação de presença" className="flex flex-wrap gap-1.5">
        {MODOS_PRESENCA.map((m) => (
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
            {ROTULO_MODO_PRESENCA[m]}
          </button>
        ))}
      </div>
      <p className="text-[11px] text-label-tertiary">{DESCRICAO_MODO[modo]}</p>

      {modo === "teste" ? (
        <div className="space-y-2 rounded-lg border border-border bg-secondary/40 p-3">
          <label className="block">
            <span className="text-xs font-semibold text-muted-foreground">
              Telefones de teste (o WhatsApp do responsável no formulário, separados por vírgula)
            </span>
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
              <strong className="text-foreground">Teste acelerado</strong>: a confirmação sai em até 5 min para uma reunião
              de amanhã (sem esperar as 24h exatas, mesmo se agendada hoje), e o Follow-up 1 de quem remarcou sai em 10
              min. O 2º pedido e o link de 1h seguem os horários reais.
            </span>
          </label>
        </div>
      ) : null}

      <Button onClick={salvar} disabled={pending || !sujo}>
        {pending ? "Salvando…" : "Salvar"}
      </Button>
    </Card>
  );
}

function ResumoPresenca({ painel }: { painel: PresencaPainel }) {
  const { resumo, reunioes, periodoDias } = painel;
  return (
    <Card className="space-y-3 p-4">
      <h3 className="text-sm font-bold text-foreground">Últimos {periodoDias} dias</h3>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Confirmação pedida" value={resumo.pedidas} context={`${resumo.reunioes} reuniões vistas`} icon={CalendarClock} accent="blue" />
        <StatCard label="Confirmaram" value={resumo.confirmadas} context={pct(resumo.confirmadas, resumo.pedidas)} icon={CalendarCheck} accent="green" />
        <StatCard label="Remarcaram" value={resumo.remarcadas} context={pct(resumo.remarcadas, resumo.pedidas)} icon={CalendarX} accent="orange" />
        <StatCard label="Sem confirmação" value={resumo.semResposta} context="avisadas 1h antes" icon={Users} accent="red" />
      </div>
      {reunioes.length === 0 ? (
        <p className="text-xs text-muted-foreground">Nenhuma reunião passou pelo fluxo ainda.</p>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {reunioes.map((r) => {
            const d = descreverReuniao(r);
            return (
              <li key={r.execucaoId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-foreground">
                    {r.atleta ?? "Atleta"}
                    {r.teste ? (
                      <Badge tone="orange" size="sm" className="ml-2">
                        Teste
                      </Badge>
                    ) : null}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {dataReuniao(r.inicio)}
                    {r.responsavel ? ` · ${r.responsavel}` : ""}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge tone={d.tom} size="sm">
                    {d.rotulo}
                  </Badge>
                  {r.dealId ? (
                    <Link href={`/pipeline?deal=${r.dealId}`} className="text-xs font-semibold text-primary hover:underline">
                      Abrir deal
                    </Link>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

function RoteiroPresenca() {
  const [idioma, setIdioma] = useState<IdiomaPresenca>("pt");
  const roteiro = useMemo(() => roteiroPresenca(idioma), [idioma]);
  return (
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-bold text-foreground">Mensagens da confirmação de presença</h3>
        <div role="group" aria-label="Idioma do roteiro de presença" className="flex gap-1">
          {IDIOMAS_PRESENCA.map((i) => (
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
              {ROTULO_IDIOMA[i]}
            </button>
          ))}
        </div>
      </div>
      <p className="text-[11px] text-label-tertiary">
        Textos do quadro do chatbot. O idioma é o do formulário da família. Data e hora saem no horário de Brasília.
      </p>
      <ol className="grid gap-3 lg:grid-cols-2">
        {roteiro.map((m) => (
          <li key={m.codigo} className="space-y-1.5">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <Badge tone={m.interna ? "neutral" : "brand"} size="sm">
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
            </Bolha>
          </li>
        ))}
      </ol>
    </Card>
  );
}
