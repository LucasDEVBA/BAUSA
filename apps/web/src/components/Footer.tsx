"use client";

import { memo } from "react";
import Image from "next/image";
import { Instagram, Mail, Youtube } from "lucide-react";

import logoWhite from "@/assets/logo-white.png";
import { useLanguage } from "@/i18n";
import { Link } from "@/i18n/navigation";

const CONTACT_EMAIL = "contato@bolsaatletausa.com";

const SOCIAL_LINKS = [
  { label: "Instagram", href: "https://instagram.com/bolsaatletausa", icon: Instagram },
  { label: "YouTube", href: "https://youtube.com/@bolsaatletausa", icon: Youtube },
] as const;

interface FooterProps {
  /** "attached" continua o CTA final escuro da LP; "standalone" fecha páginas claras (legais). */
  variant?: "attached" | "standalone";
}

const FOCUS_CLASS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#a9c0f2]";
const ROUND_BUTTON_CLASS = `ba-glass-dark grid h-11 w-11 place-items-center rounded-full text-white/85 transition-[transform,background-color,color] duration-500 hover:-translate-y-0.5 hover:bg-white/[0.14] hover:text-white ${FOCUS_CLASS}`;
const LEGAL_LINK_CLASS = `inline-flex min-h-[44px] items-center rounded-sm underline-offset-4 transition-colors hover:text-white hover:underline sm:min-h-[28px] ${FOCUS_CLASS}`;

const Footer = memo(({ variant = "attached" }: FooterProps) => {
  const { t } = useLanguage();
  const standalone = variant === "standalone";

  return (
    <footer
      className={`ba-dark relative isolate overflow-hidden pb-[max(28px,env(safe-area-inset-bottom))] ${
        standalone ? "rounded-t-[clamp(28px,4vw,56px)] pt-[clamp(40px,5vw,64px)]" : ""
      }`}
    >
      <div aria-hidden="true" className="ba-glow bottom-[-260px] left-[30%] h-[420px] w-[620px] bg-[rgba(31,63,163,0.35)]" />

      <div className="ba-wrap relative z-[2]">
        <div
          className={`flex flex-col items-center gap-6 md:flex-row md:justify-between ${
            standalone ? "" : "border-t border-white/[0.1] pt-8.5"
          }`}
        >
          {/* O PNG tem muita margem transparente: a moldura recorta só a marca */}
          <div className="relative h-[67px] w-[125px] flex-none overflow-hidden">
            <Image src={logoWhite} alt="Bolsa Atleta USA" width={145} className="absolute left-[-10px] top-[-12px] h-auto w-[145px] max-w-none" />
          </div>

          <div className="flex items-center gap-3">
            {SOCIAL_LINKS.map(({ label, href, icon: Icon }) => (
              <a key={label} href={href} aria-label={label} target="_blank" rel="noopener noreferrer" className={ROUND_BUTTON_CLASS}>
                <Icon className="h-[18px] w-[18px]" aria-hidden="true" />
              </a>
            ))}
            <a href={`mailto:${CONTACT_EMAIL}`} aria-label={CONTACT_EMAIL} className={ROUND_BUTTON_CLASS}>
              <Mail className="h-[18px] w-[18px]" aria-hidden="true" />
            </a>
          </div>

          <div className="text-center text-[12.5px] text-[rgba(232,238,255,0.72)] md:text-right">
            <p className="m-0">{t("landing.footer.copyright")}</p>
            {/* A Meta exige política de privacidade alcançável a partir do site
                para aprovar o app do Instagram — e, independente disso, é o
                lugar onde qualquer pessoa espera encontrar. */}
            <p className="m-0 mt-1 flex flex-wrap items-center justify-center gap-x-3 md:justify-end">
              <Link href="/privacidade" className={LEGAL_LINK_CLASS}>
                {t("landing.footer.privacidade")}
              </Link>
              <span aria-hidden="true" className="opacity-40">·</span>
              <Link href="/exclusao-de-dados" className={LEGAL_LINK_CLASS}>
                {t("landing.footer.exclusaoDados")}
              </Link>
            </p>
          </div>
        </div>
      </div>
    </footer>
  );
});

Footer.displayName = "Footer";

export default Footer;
