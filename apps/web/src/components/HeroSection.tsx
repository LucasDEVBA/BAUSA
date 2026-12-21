"use client";

import { memo } from "react";
import Image from "next/image";
import { ChevronDown, ShieldCheck } from "lucide-react";

import athleteLiz from "@/assets/athlete-liz.jpeg";
import benjamin from "@/assets/benjamin.jpeg";
import logoWhite from "@/assets/logo-white.png";
import { useLanguage } from "@/i18n";
import BrandCta from "./brand/BrandCta";
import MeshBackground from "./brand/MeshBackground";
import RegisteredText from "./brand/RegisteredText";
import { revealDelay } from "./brand/revealDelay";

// URL estática (public/): o layout já faz o preload declarativo dela
const HERO_IMAGE_URL = "/hero-campus.jpg";
const SAFE_LETTERS = ["S", "A", "F", "E"] as const;

/** Composição em camadas: cada [data-depth] reage ao mouse em uma profundidade diferente. */
const HeroStage = () => {
  const { t } = useLanguage();

  return (
    <div className="relative h-[350px] sm:h-[460px] lg:h-[min(500px,64svh)] lg:min-h-[420px]" data-tilt-stage>
      <figure
        className="ba-glass ba-rise-scale absolute inset-[0_0_34px_24px] m-0 overflow-hidden rounded-[22px] p-1.5 sm:inset-[0_0_42px_38px] sm:rounded-[26px] sm:p-2"
        style={revealDelay(1)}
        data-depth="6"
      >
        <div className="relative h-full w-full overflow-hidden rounded-[17px] sm:rounded-[19px]">
          <img
            src={HERO_IMAGE_URL}
            alt={t("landing.hero.imgAlt")}
            className="h-full w-full object-cover"
            fetchPriority="high"
            decoding="async"
            width={1920}
            height={1088}
          />
          <div className="absolute inset-0 bg-[linear-gradient(180deg,rgba(15,35,87,0.1)_40%,rgba(10,26,69,0.78)_100%),linear-gradient(90deg,rgba(31,63,163,0.2),transparent_45%)]" />
          {/* Quem somos: a marca que abria o hero agora assina a foto do campus */}
          <div className="absolute bottom-[62px] right-3.5 h-[50px] w-[92px] overflow-hidden sm:bottom-[78px] sm:right-6 sm:h-[68px] sm:w-[126px]">
            <Image
              src={logoWhite}
              alt="Bolsa Atleta USA"
              width={146}
              loading="eager"
              className="absolute left-[-7px] top-[-9px] h-auto w-[106px] max-w-none sm:left-[-10px] sm:top-[-12px] sm:w-[146px]"
            />
          </div>
        </div>
      </figure>

      <div
        className="ba-glass ba-rise-scale ba-float-b absolute -right-3 -top-5 z-[1] hidden aspect-[9/16] w-[clamp(88px,7.4vw,108px)] rounded-[18px] p-[5px] sm:block"
        style={revealDelay(3)}
        data-depth="18"
      >
        <Image src={athleteLiz} alt="Liz Valverde" sizes="108px" className="h-full w-full rounded-[13px] object-cover" />
      </div>

      <div
        className="ba-glass ba-rise-scale ba-float-a absolute bottom-0 left-0 z-[3] aspect-[9/16] w-[94px] rounded-[16px] p-1 sm:w-[clamp(124px,10.8vw,156px)] sm:rounded-[18px] sm:p-[5px]"
        style={revealDelay(2)}
        data-depth="22"
      >
        {/* A arte traz uma faixa com o sobrenome cortado no pé; o zoom a partir do topo a deixa fora */}
        <div className="h-full w-full overflow-hidden rounded-[12px] sm:rounded-[13px]">
          <Image
            src={benjamin}
            alt="Benjamin Bertolucci"
            sizes="(max-width: 640px) 98px, 164px"
            className="h-full w-full origin-top scale-[1.05] object-cover"
          />
        </div>
      </div>

      <div
        className="ba-glass ba-rise absolute bottom-3 right-[-4px] z-[4] flex max-w-[196px] items-center gap-2.5 rounded-[14px] !bg-white/[0.92] px-3 py-2.5 sm:right-[-10px] sm:max-w-[226px] sm:gap-3 sm:rounded-2xl sm:px-3.5 sm:py-3"
        style={revealDelay(4)}
        data-depth="30"
      >
        <span className="grid h-8 w-8 flex-none place-items-center rounded-[10px] bg-[linear-gradient(140deg,var(--ba-blue-2),var(--ba-blue)_60%,var(--ba-navy))] shadow-[inset_0_1px_0_rgba(255,255,255,0.4),0_10px_20px_-8px_rgba(31,63,163,0.7)] sm:h-9 sm:w-9 sm:rounded-[11px]">
          <ShieldCheck className="h-4 w-4 text-white sm:h-[18px] sm:w-[18px]" aria-hidden="true" />
        </span>
        <b className="font-[family-name:var(--ba-display)] text-[12px] font-semibold leading-[1.25] tracking-[-0.01em] text-[var(--ba-navy)] sm:text-[13px]">
          {t("landing.hero.activeTracking")}
        </b>
      </div>

      <div
        className="ba-glass ba-rise absolute left-0 top-4 z-[4] flex items-center gap-2.5 rounded-[14px] !bg-white/[0.92] px-2.5 py-2 sm:left-[-4px] sm:top-[30px] sm:rounded-2xl sm:py-2.5 sm:pl-2.5 sm:pr-3.5"
        style={revealDelay(5)}
        data-depth="26"
      >
        <span className="flex gap-[5px]" aria-hidden="true">
          {SAFE_LETTERS.map((letter) => (
            <i
              key={letter}
              className={`grid h-[22px] w-[22px] place-items-center rounded-[7px] font-[family-name:var(--ba-display)] text-[11px] font-bold not-italic text-white sm:h-6 sm:w-6 sm:text-xs ${
                letter === "F"
                  ? "bg-[linear-gradient(150deg,var(--ba-wine-2),var(--ba-wine))]"
                  : "bg-[linear-gradient(150deg,#3d61c8,var(--ba-blue))]"
              }`}
            >
              {letter}
            </i>
          ))}
        </span>
        <b className="hidden whitespace-nowrap font-[family-name:var(--ba-display)] text-[12.5px] font-semibold tracking-[-0.01em] text-[var(--ba-navy)] sm:block">
          {t("landing.founder.credentials.safe")}
        </b>
      </div>
    </div>
  );
};

const HeroSection = memo(() => {
  const { t } = useLanguage();

  return (
    <section className="relative isolate" aria-labelledby="hero-title">
      {/* A malha some aos poucos no fim: a seção seguinte começa no fundo liso, sem linha na emenda */}
      <MeshBackground grid className="[mask-image:linear-gradient(180deg,#000_calc(100%_-_180px),transparent)]" />

      <div className="ba-wrap relative z-[2] grid items-center gap-8 pb-10 pt-[88px] sm:pb-14 lg:min-h-[min(100svh,740px)] lg:grid-cols-[1.02fr_1fr] lg:gap-[clamp(32px,4.4vw,64px)] lg:pt-[104px]">
        <div className="max-w-[560px]">
          <h1
            id="hero-title"
            className="ba-display ba-h1 ba-rise m-0 text-[var(--ba-navy)]"
            style={revealDelay(0)}
          >
            {t("landing.hero.headline1")}{" "}
            <span className="ba-serif ba-grad-text block pb-[0.08em] text-[1.06em] tracking-[-0.02em]">
              <RegisteredText text={t("landing.hero.headline2")} />
            </span>
          </h1>

          <p className="ba-lead ba-rise mt-4 max-w-[460px] sm:mt-5" style={revealDelay(1)}>
            {t("landing.hero.sub1")} {t("landing.hero.sub2")} {t("landing.hero.sub3")}
          </p>

          <div className="ba-rise mt-6 flex flex-col gap-2.5 sm:mt-7 sm:flex-row sm:flex-wrap sm:gap-3" style={revealDelay(2)}>
            <BrandCta source="hero">{t("landing.hero.cta")}</BrandCta>
            <BrandCta href="#o-que-e" variant="ghost">
              {t("landing.hero.learnMore")}
              <ChevronDown aria-hidden="true" className="group-hover:!translate-x-0" />
            </BrandCta>
          </div>
        </div>

        <HeroStage />
      </div>
    </section>
  );
});

HeroSection.displayName = "HeroSection";

export default HeroSection;
