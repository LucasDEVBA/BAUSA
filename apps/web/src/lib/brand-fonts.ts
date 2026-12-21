import { Instrument_Serif, Plus_Jakarta_Sans, Sora } from "next/font/google";

// Identidade "Premium Glass": Sora nos títulos, Plus Jakarta no texto e
// Instrument Serif itálico só como acento de uma palavra por título.
// Arquivo separado do lib/fonts para que /forms e /acesso não carreguem estas fontes.
const sora = Sora({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-sora",
});

const jakarta = Plus_Jakarta_Sans({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-jakarta",
});

const instrumentSerif = Instrument_Serif({
  subsets: ["latin"],
  weight: "400",
  style: "italic",
  display: "swap",
  variable: "--font-instrument",
});

export const brandFontVariables = [sora.variable, jakarta.variable, instrumentSerif.variable].join(" ");
