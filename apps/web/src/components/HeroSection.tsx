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
    <div className="relative h-[430px] sm:h-[560px] lg:h-[min(640px,72svh)] lg:min-h-[520px]" data-tilt-stage>
      <figure
        className="ba-glass ba-rise-scale absolute inset-[0_0_40px_28px] m-0 overflow-hidden rounded-[28px] p-[7px] sm:inset-[0_0_54px_46px] sm:rounded-[34px] sm:p-2.5"
        style={revealDelay(1)}
        data-depth="6"
      >
        <div className="relative h-full w-full overflow-hidden rounded-[22px] sm:rounded-[26px]">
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
          <div className="absolute bottom-[78px] right-4 h-[62px] w-[112px] overflow-hidden sm:bottom-[104px] sm:right-7 sm:h-[86px] sm:w-[156px]">
            <Image
              src={logoWhite}
              alt="Bolsa Atleta USA"
              width={184}
              loading="eager"
              className="absolute left-[-10px] top-[-13px] h-auto w-[132px] max-w-none sm:left-[-14px] sm:top-[-18px] sm:w-[184px]"
            />
          </div>
        </div>
      </figure>

      <div
        className="ba-glass ba-rise-scale ba-float-b absolute -right-3.5 -top-7 z-[1] hidden aspect-[9/16] w-[clamp(110px,10vw,140px)] rounded-[22px] p-1.5 sm:block"
        style={revealDelay(3)}
        data-depth="18"
      >
        <Image src={athleteLiz} alt="Liz Valverde" sizes="140px" className="h-full w-full rounded-[17px] object-cover" />
      </div>

      <div
        className="ba-glass ba-rise-scale ba-float-a absolute bottom-0 left-0 z-[3] aspect-[9/16] w-[112px] rounded-[18px] p-[5px] sm:w-[clamp(150px,15vw,206px)] sm:rounded-[22px] sm:p-1.5"
        style={revealDelay(2)}
        data-depth="22"
      >
        <Image
          src={benjamin}
          alt="Benjamin Bertolucci"
          sizes="(max-width: 640px) 112px, 206px"
          className="h-full w-full rounded-[14px] object-cover sm:rounded-[17px]"
        />
      </div>

      <div
        className="ba-glass ba-rise absolute bottom-3 right-[-4px] z-[4] flex max-w-[212px] items-center gap-2.5 rounded-2xl !bg-white/[0.92] px-[13px] py-[11px] sm:right-[-12px] sm:max-w-[280px] sm:gap-3.5 sm:rounded-[20px] sm:px-[18px] sm:py-4"
        style={revealDelay(4)}
        data-depth="30"
      >
        <span className="grid h-9 w-9 flex-none place-items-center rounded-[11px] bg-[linear-gradient(140deg,var(--ba-blue-2),var(--ba-blue)_60%,var(--ba-navy))] shadow-[inset_0_1px_0_rgba(255,255,255,0.4),0_10px_20px_-8px_rgba(31,63,163,0.7)] sm:h-[46px] sm:w-[46px] sm:rounded-[14px]">
          <ShieldCheck className="h-[18px] w-[18px] text-white sm:h-[22px] sm:w-[22px]" aria-hidden="true" />
        </span>
        <b className="font-[family-name:var(--ba-display)] text-[13px] font-semibold leading-[1.25] tracking-[-0.015em] text-[var(--ba-navy)] sm:text-[15px]">
          {t("landing.hero.activeTracking")}
        </b>
      </div>

      <div
        className="ba-glass ba-rise absolute left-0 top-5 z-[4] flex items-center gap-3 rounded-[18px] !bg-white/[0.92] px-3 py-2.5 sm:left-[-6px] sm:top-[38px] sm:rounded-[20px] sm:py-3.5 sm:pl-3.5 sm:pr-4"
        style={revealDelay(5)}
        data-depth="26"
      >
        <span className="flex gap-[5px]" aria-hidden="true">
          {SAFE_LETTERS.map((letter) => (
            <i
              key={letter}
              className={`grid h-[26px] w-[26px] place-items-center rounded-lg font-[family-name:var(--ba-display)] text-[12.5px] font-bold not-italic text-white sm:h-[30px] sm:w-[30px] sm:rounded-[9px] sm:text-sm ${
                letter === "F"
                  ? "bg-[linear-gradient(150deg,var(--ba-wine-2),var(--ba-wine))]"
                  : "bg-[linear-gradient(150deg,#3d61c8,var(--ba-blue))]"
              }`}
            >
              {letter}
            </i>
          ))}
        </span>
        <b className="hidden whitespace-nowrap font-[family-name:var(--ba-display)] text-[13.5px] font-semibold tracking-[-0.01em] text-[var(--ba-navy)] sm:block">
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

      <div className="ba-wrap relative z-[2] grid min-h-[100svh] items-center gap-[38px] pb-12 pt-[96px] sm:pb-16 lg:grid-cols-[1.02fr_1fr] lg:gap-[clamp(28px,4vw,64px)] lg:pt-[116px]">
        <div className="max-w-[680px] lg:max-w-[620px]">
          <h1
            id="hero-title"
            className="ba-display ba-rise m-0 text-[clamp(40px,11.4vw,50px)] text-[var(--ba-navy)] sm:text-[clamp(46px,6.1vw,92px)]"
            style={revealDelay(0)}
          >
            {t("landing.hero.headline1")}{" "}
            <span className="ba-serif ba-grad-text block pb-[0.08em] text-[1.06em] tracking-[-0.02em]">
              <RegisteredText text={t("landing.hero.headline2")} />
            </span>
          </h1>

          <p className="ba-lead ba-rise mt-5 max-w-[540px] sm:mt-7" style={revealDelay(1)}>
            {t("landing.hero.sub1")} {t("landing.hero.sub2")} {t("landing.hero.sub3")}
          </p>

          <div className="ba-rise mt-7 flex flex-col gap-2.5 sm:mt-9 sm:flex-row sm:flex-wrap sm:gap-3" style={revealDelay(2)}>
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
