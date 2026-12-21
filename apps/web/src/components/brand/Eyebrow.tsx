import type { ReactNode } from "react";

import { revealDelay } from "./revealDelay";

interface EyebrowProps {
  children: ReactNode;
  tone?: "light" | "dark";
  className?: string;
}

const TONE_CLASS = {
  light: "ba-glass",
  dark: "ba-glass-dark !text-[#cfdcff]",
} as const;

/** Etiqueta em vidro que abre cada seção. */
export default function Eyebrow({ children, tone = "light", className = "" }: EyebrowProps) {
  return (
    <span
      className={`ba-eyebrow ba-rv max-sm:!text-[11px] max-sm:!tracking-[0.1em] ${TONE_CLASS[tone]} ${className}`}
      style={revealDelay(0)}
    >
      <span className="ba-dot" />
      {children}
    </span>
  );
}
