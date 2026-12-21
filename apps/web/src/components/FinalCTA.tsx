"use client";

import { memo } from "react";

import { useLanguage } from "@/i18n";
import BrandCta from "./brand/BrandCta";
import Eyebrow from "./brand/Eyebrow";
import { revealDelay } from "./brand/revealDelay";

const CAMPUS_IMAGE_URL = "/hero-campus.jpg";

const FinalCTA = memo(() => {
  const { t } = useLanguage();

  return (
    <section
      className="ba-dark relative isolate overflow-hidden rounded-t-[clamp(28px,4vw,56px)] pb-[clamp(48px,5.8vw,82px)] pt-[clamp(62px,7.4vw,108px)]"
      aria-labelledby="final-cta-title"
    >
      {/* O campus do hero volta tingido de navy: a página termina onde a jornada começou */}
      <div aria-hidden="true" className="absolute inset-0 -z-[1]">
        <img
          src={CAMPUS_IMAGE_URL}
          alt=""
          width={1920}
          height={1088}
          loading="lazy"
          decoding="async"
          className="h-full w-full object-cover object-[50%_40%] opacity-[0.34]"
        />
        <div className="absolute inset-0 bg-[linear-gradient(180deg,rgba(10,26,69,0.74)_0%,rgba(10,26,69,0.86)_55%,var(--ba-navy-2)_100%)]" />
      </div>
      <div aria-hidden="true" className="ba-glow left-[-160px] top-[-120px] h-[420px] w-[420px] animate-[ba-drift1_30s_ease-in-out_infinite_alternate] bg-[rgba(71,107,192,0.5)] sm:h-[560px] sm:w-[560px]" />
      <div aria-hidden="true" className="ba-glow bottom-[8%] right-[-200px] h-[340px] w-[340px] animate-[ba-drift3_34s_ease-in-out_infinite_alternate] bg-[rgba(144,36,52,0.5)] opacity-70 sm:right-[-140px] sm:h-[520px] sm:w-[520px] sm:opacity-100" />
      <div aria-hidden="true" className="ba-lines" />
      {/* Funde o fim da seção no navy do rodapé: sem isso o halo bordô termina num corte reto */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 z-[1] h-[clamp(120px,16vw,240px)] bg-[linear-gradient(180deg,transparent,var(--ba-navy-2))]" />

      <div className="ba-wrap relative z-[2]">
        <div className="ba-glass-dark ba-rv-scale relative mx-auto max-w-[880px] overflow-hidden rounded-[24px] px-5 py-10.5 text-center sm:rounded-[32px] sm:px-12 sm:py-[clamp(48px,5.5vw,76px)]">
          {/* Luz especular no topo: reforça a leitura de vidro sobre o escuro */}
          <div aria-hidden="true" className="absolute inset-x-[12%] top-0 h-px bg-[linear-gradient(90deg,transparent,rgba(255,255,255,0.7),transparent)]" />
          <div aria-hidden="true" className="ba-glow left-1/2 top-[-140px] h-[280px] w-[520px] -translate-x-1/2 bg-[rgba(169,192,242,0.22)]" />

          <Eyebrow tone="dark">{t("landing.finalCTA.badge")}</Eyebrow>

          <h2
            id="final-cta-title"
            className="ba-display ba-title-lg ba-rv relative mx-auto mb-7.5 mt-5.5 max-w-[680px] text-balance sm:mb-9"
            style={revealDelay(2)}
          >
            {t("landing.finalCTA.title1")}{" "}
            <span className="ba-serif ba-grad-text-dark text-[1.12em] leading-[0.9]">{t("landing.finalCTA.title2")}</span>.
          </h2>

          <div className="ba-rv relative flex flex-col items-center gap-5" style={revealDelay(3)}>
            <BrandCta variant="light" source="final" className="!px-7.5">
              {t("landing.finalCTA.cta")}
            </BrandCta>
            <p className="m-0 max-w-[440px] text-balance text-[13.5px] font-medium leading-[1.5] text-[rgba(232,238,255,0.8)]">
              {t("landing.finalCTA.note")}
            </p>
          </div>
        </div>
      </div>
    </section>
  );
});

FinalCTA.displayName = "FinalCTA";

export default FinalCTA;
