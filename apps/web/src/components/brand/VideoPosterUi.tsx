import { Play, X } from "lucide-react";

/** Selo "REC" dos pôsteres de vídeo. */
export function RecBadge() {
  return (
    <span className="ba-glass-dark inline-flex items-center gap-1.5 rounded-full !bg-[rgba(10,26,69,0.55)] px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.14em] text-white">
      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#ff6b7a]" />
      REC
    </span>
  );
}

/** Botão de play em vidro. Decorativo: quem recebe o clique é o pôster inteiro. */
export function PlayBadge({ className = "" }: { className?: string }) {
  return (
    <span
      className={`grid h-11 w-11 flex-none place-items-center rounded-full bg-white/[0.2] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.45),0_14px_30px_-10px_rgba(0,0,0,0.6)] backdrop-blur-xl transition-[transform,background-color] duration-500 [transition-timing-function:var(--ba-ease)] group-hover:scale-110 group-hover:bg-[var(--ba-blue)] ${className}`}
    >
      <Play className="ml-0.5 h-[18px] w-[18px] fill-current" />
    </span>
  );
}

/** Barra de progresso ilustrativa, completa no hover. */
export function PosterProgress({ start }: { start: string }) {
  return (
    <span className="relative block h-[3px] w-full overflow-hidden rounded-full bg-white/25">
      <span
        className="absolute inset-y-0 left-0 w-[var(--start)] rounded-full bg-[linear-gradient(90deg,#fff,#b8caf7)] transition-[width] duration-700 [transition-timing-function:var(--ba-ease)] group-hover:w-full"
        style={{ "--start": start } as React.CSSProperties}
      />
    </span>
  );
}

interface CloseVideoButtonProps {
  label: string;
  onClose: () => void;
  autoFocus?: boolean;
}

export function CloseVideoButton({ label, onClose, autoFocus }: CloseVideoButtonProps) {
  return (
    <button
      type="button"
      autoFocus={autoFocus}
      onClick={(event) => {
        event.stopPropagation();
        onClose();
      }}
      aria-label={label}
      className="absolute right-3 top-3 z-20 grid h-11 w-11 place-items-center rounded-full bg-black/60 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.3)] backdrop-blur-xl transition-colors hover:bg-black/80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
    >
      <X className="h-[18px] w-[18px]" aria-hidden="true" />
    </button>
  );
}
