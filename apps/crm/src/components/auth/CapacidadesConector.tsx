import { Ban, ChevronDown, Eye, Lock, MousePointerClick, PenLine, Send } from "lucide-react";

import {
  ACOES_COM_CLIQUE,
  type Capacidade,
  CONSULTAS,
  ENVIO_DIRETO,
  NUNCA_FAZ,
  PREPAROS,
  TOTAL_CONSULTAS,
  TRAVAS,
  TRAVAS_ENVIO,
} from "@/lib/mcp/capacidades";

type Icone = typeof Eye;

interface SecaoProps {
  icone: Icone;
  titulo: string;
  resumo: string;
  aberta?: boolean;
  children: React.ReactNode;
}

/** Seção recolhível nativa (details/summary): teclado e leitor de tela sem JS. */
function Secao({ icone: IconeSecao, titulo, resumo, aberta = true, children }: SecaoProps) {
  return (
    <details open={aberta} className="group border-t border-border/70 py-3 first:border-t-0 first:pt-0">
      <summary className="flex cursor-pointer list-none items-start gap-2.5 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-primary/40 [&::-webkit-details-marker]:hidden">
        <IconeSecao aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold text-foreground">{titulo}</span>
          <span className="block text-xs text-muted-foreground">{resumo}</span>
        </span>
        <ChevronDown
          aria-hidden
          className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180 motion-reduce:transition-none"
        />
      </summary>
      <div className="mt-2.5 pl-6.5">{children}</div>
    </details>
  );
}

function ListaCapacidades({ itens }: { itens: readonly Capacidade[] }) {
  return (
    <ul className="space-y-2">
      {itens.map((c) => (
        <li key={c.titulo}>
          <p className="text-sm font-medium text-foreground">{c.titulo}</p>
          <p className="text-xs leading-relaxed text-muted-foreground">{c.detalhe}</p>
        </li>
      ))}
    </ul>
  );
}

function ListaSimples({ itens }: { itens: readonly string[] }) {
  return (
    <ul className="list-disc space-y-1.5 pl-4 marker:text-muted-foreground">
      {itens.map((t) => (
        <li key={t} className="text-xs leading-relaxed text-foreground">
          {t}
        </li>
      ))}
    </ul>
  );
}

/**
 * Tudo o que o conector do Claude faz, para a pessoa decidir com o quadro
 * completo. `comAcoes` = cliente que desenha as telas (Claude web/app); os
 * demais (ex.: Claude Code) só consultam.
 */
export function CapacidadesConector({ comAcoes }: { comAcoes: boolean }) {
  return (
    <div className="mt-5 rounded-lg border border-border/70 bg-background px-4 py-4">
      <p className="text-xs font-medium text-muted-foreground">
        {comAcoes
          ? `${TOTAL_CONSULTAS} consultas, ${PREPAROS.length} preparos e ${ACOES_COM_CLIQUE.length} ações que só acontecem com o seu clique.`
          : `${TOTAL_CONSULTAS} consultas, só leitura.`}
      </p>

      <div className="mt-3">
        <Secao
          icone={Eye}
          titulo="Consultar"
          resumo="O Claude faz sozinho, só lendo. Nada muda no Engine."
        >
          <div className="space-y-3">
            {CONSULTAS.map((grupo) => (
              <section key={grupo.titulo} aria-label={grupo.titulo}>
                <p className="mb-1.5 text-caption-1 font-semibold uppercase tracking-wide text-label-tertiary">
                  {grupo.titulo}
                </p>
                <ListaCapacidades itens={grupo.itens} />
              </section>
            ))}
          </div>
        </Secao>

        {comAcoes ? (
          <>
            <Secao
              icone={PenLine}
              titulo="Preparar"
              resumo="A partir do que você pede no chat, abre um quadro preenchido. Não executa."
            >
              <ListaCapacidades itens={PREPAROS} />
            </Secao>
            <Secao
              icone={MousePointerClick}
              titulo="Só com o seu clique"
              resumo="Acontece quando você clica Confirmar ou Enviar no quadro."
            >
              <ListaCapacidades itens={ACOES_COM_CLIQUE} />
            </Secao>
            <Secao icone={Lock} titulo="Travas de segurança" resumo="Valem para as ações do conector principal.">
              <ListaSimples itens={TRAVAS} />
            </Secao>
          </>
        ) : (
          <p className="border-t border-border/70 pt-3 text-xs text-muted-foreground">
            Esta conexão é só de leitura: não aprova leads, não move deals e não envia mensagens. As ações existem só
            no Claude (site ou app) ou no próprio Engine.
          </p>
        )}

        <Secao icone={Ban} titulo="O que ele nunca faz" resumo="Limites fixos do conector principal.">
          <ListaSimples itens={NUNCA_FAZ} />
        </Secao>

        {comAcoes && (
          <Secao
            icone={Send}
            titulo="Conector de envio (/easy-whatsapp e /easy-email)"
            resumo="É outro endereço (/api/mcp-envio). Só vale se você adicionou esse endereço no Claude."
          >
            <ListaCapacidades itens={ENVIO_DIRETO} />
            <div className="mt-3">
              <ListaSimples itens={TRAVAS_ENVIO} />
            </div>
          </Secao>
        )}
      </div>
    </div>
  );
}
