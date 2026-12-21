"use client";

import { memo, useEffect, useRef, useState } from "react";
import Image from "next/image";

import logoHorizontal from "@/assets/logo-horizontal.png";
import { useLanguage } from "@/i18n";
import { Link } from "@/i18n/navigation";
import { trackCtaClick } from "@/lib/tracking/events";
import LanguageSelector from "./LanguageSelector";

const Header = memo(() => {
  const { t } = useLanguage();
  const sentinelRef = useRef<HTMLDivElement>(null);
  const [scrolled, setScrolled] = useState(false);

  // A pílula ganha opacidade depois que o topo da página sai da tela
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel) return;
    const observer = new IntersectionObserver(([entry]) => setScrolled(!entry.isIntersecting));
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, []);

  return (
    <>
      <div ref={sentinelRef} aria-hidden="true" className="pointer-events-none absolute left-0 top-0 h-10 w-px" />
      <header className="pointer-events-none fixed inset-x-0 top-[max(10px,env(safe-area-inset-top))] z-50 px-[var(--ba-gutter)] sm:top-[max(14px,env(safe-area-inset-top))] print:hidden">
        <div
          className={`ba-glass pointer-events-auto mx-auto flex h-[56px] max-w-[1180px] items-center justify-between gap-4 rounded-full pl-3.5 pr-2 transition-[background-color] duration-500 sm:h-[62px] sm:pl-4.5 sm:pr-[8px] ${
            scrolled ? "!bg-white/[0.86]" : ""
          }`}
        >
          <Link
            href="/"
            aria-label="Bolsa Atleta USA"
            className="relative block h-[45px] w-[85px] flex-none overflow-hidden rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ba-blue-2)] sm:h-[52px] sm:w-[99px]"
          >
            {/* O arquivo do logo tem margem interna; o recorte por CSS evita redesenhar a marca */}
            <Image
              src={logoHorizontal}
              alt="Bolsa Atleta USA"
              width={114}
              loading="eager"
              className="absolute -left-[7px] -top-2 h-auto w-[98px] max-w-none sm:-left-2 sm:-top-2.5 sm:w-[114px]"
            />
          </Link>

          <nav className="flex items-center gap-2">
            {/* Alvo de toque de 44px sem mexer no seletor, que é compartilhado com /forms e /acesso */}
            <div className="rounded-full bg-white/55 shadow-[inset_0_0_0_1px_var(--ba-stroke)] [&>div>button]:min-h-[44px] [&>div>button]:min-w-[44px] [&>div>button]:justify-center [&>div>button]:px-3">
              <LanguageSelector variant="light" />
            </div>
            <Link
              href="/forms"
              onClick={() => trackCtaClick("header")}
              className="ba-btn ba-btn-primary hidden !min-h-[46px] !px-5 !py-0 !text-[14px] sm:inline-flex"
            >
              {t("header.contact")}
            </Link>
          </nav>
        </div>
      </header>
    </>
  );
});

Header.displayName = "Header";

export default Header;
