import type { CSSProperties } from "react";

/** Ordem de entrada de um bloco .ba-rv/.ba-rise: cada passo soma 90ms de atraso. */
export const revealDelay = (step: number) => ({ "--d": step }) as CSSProperties;
