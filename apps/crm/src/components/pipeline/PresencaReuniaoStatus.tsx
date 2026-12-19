"use client";

import { useEffect, useState } from "react";

import { Badge } from "@/components/ui";
import {
  ROTULO_STATUS_PRESENCA,
  TOM_STATUS_PRESENCA,
  statusPresencaDoDeal,
  type StatusPresenca,
} from "@/lib/confirmacao-presenca-shared";
import { createBrowserClient } from "@/lib/supabase-browser";

// ════════════════════════════════════════════════════════════════════════
// Status da confirmação de presença no bloco de reunião do deal.
//
// Leitura PRÓPRIA (não entra no select principal do deal): se a migration
// das colunas ainda não estiver aplicada, a consulta falha e o selo some —
// o detalhe do deal nunca quebra por causa dele.
// ════════════════════════════════════════════════════════════════════════

interface LinhaPresenca {
  reuniao_confirmacao: string | null;
  reuniao_confirmacao_evento: string | null;
  google_calendar_event_id: string | null;
  reuniao_data: string | null;
}

export function PresencaReuniaoStatus({ dealId }: { dealId: string }) {
  const [status, setStatus] = useState<StatusPresenca | null>(null);

  useEffect(() => {
    let cancelado = false;
    const supabase = createBrowserClient();
    supabase
      .from("deals")
      .select("reuniao_confirmacao, reuniao_confirmacao_evento, google_calendar_event_id, reuniao_data")
      .eq("id", dealId)
      .maybeSingle()
      .then(({ data, error }) => {
        if (cancelado) return;
        if (error) {
          console.warn({ level: "warn", action: "presenca_status_deal", error: error.message });
          setStatus(null);
          return;
        }
        setStatus(data ? statusPresencaDoDeal(data as LinhaPresenca) : null);
      });
    return () => {
      cancelado = true;
    };
  }, [dealId]);

  if (!status) return null;
  return (
    <div>
      <p className="text-xs text-muted-foreground">Confirmação de presença</p>
      <Badge tone={TOM_STATUS_PRESENCA[status]} size="sm" className="mt-0.5">
        {ROTULO_STATUS_PRESENCA[status]}
      </Badge>
    </div>
  );
}
