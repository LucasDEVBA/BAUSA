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
    <div className="relative h-[390px] sm:h-[510px] lg:h-[min(570px,68svh)] lg:min-h-[470px]" data-tilt-stage>
      <figure
        className="ba-glass ba-rise-scale absolute inset-[0_0_36px_26px] m-0 overflow-hidden rounded-[24px] p-[6px] sm:inset-[0_0_48px_42px] sm:rounded-[30px] sm:p-[9px]"
        style={revealDelay(1)}
        data-depth="6"
      >
        <div className="relative h-full w-full overflow-hidden rounded-[20px] sm:rounded-[22px]">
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
          <div className="absolute bottom-[70px] right-3.5 h-[55px] w-[103px] overflow-hidden sm:bottom-[92px] sm:right-6.5 sm:h-[76px] sm:w-[142px]">
            <Image
              src={logoWhite}
              alt="Bolsa Atleta USA"
              width={165}
              loading="eager"
              className="absolute left-[-8px] top-[-10px] h-auto w-[119px] max-w-none sm:left-[-12px] sm:top-[-14px] sm:w-[165px]"
            />
          </div>
        </div>
      </figure>

      <div
        className="ba-glass ba-rise-scale ba-float-b absolute -right-[13px] -top-6 z-[1] hidden aspect-[9/16] w-[clamp(100px,8.7vw,124px)] rounded-[20px] p-[6px] sm:block"
        style={revealDelay(3)}
        data-depth="18"
      >
        <Image src={athleteLiz} alt="Liz Valverde" sizes="124px" className="h-full w-full rounded-[15px] object-cover" />
      </div>

      <div
        className="ba-glass ba-rise-scale ba-float-a absolute bottom-0 left-0 z-[3] aspect-[9/16] w-[104px] rounded-[17px] p-[4px] sm:w-[clamp(136px,12.9vw,180px)] sm:rounded-[20px] sm:p-[6px]"
        style={revealDelay(2)}
        data-depth="22"
      >
        {/* A arte traz uma faixa com o sobrenome cortado no pé; o zoom a partir do topo a deixa fora */}
        <div className="h-full w-full overflow-hidden rounded-[13px] sm:rounded-[15px]">
          <Image
            src={benjamin}
            alt="Benjamin Bertolucci"
            sizes="(max-width: 640px) 108px, 190px"
            className="h-full w-full origin-top scale-[1.05] object-cover"
          />
        </div>
      </div>

      <div
        className="ba-glass ba-rise absolute bottom-3 right-[-4px] z-[4] flex max-w-[204px] items-center gap-2.5 rounded-[15px] !bg-white/[0.92] px-[12px] py-[10px] sm:right-[-11px] sm:max-w-[252px] sm:gap-[13px] sm:rounded-[18px] sm:px-[16px] sm:py-3.5"
        style={revealDelay(4)}
        data-depth="30"
      >
        <span className="grid h-8.5 w-8.5 flex-none place-items-center rounded-[10px] bg-[linear-gradient(140deg,var(--ba-blue-2),var(--ba-blue)_60%,var(--ba-navy))] shadow-[inset_0_1px_0_rgba(255,255,255,0.4),0_10px_20px_-8px_rgba(31,63,163,0.7)] sm:h-[40px] sm:w-[40px] sm:rounded-[12px]">
          <ShieldCheck className="h-[17px] w-[17px] text-white sm:h-[20px] sm:w-[20px]" aria-hidden="true" />
        </span>
        <b className="font-[family-name:var(--ba-display)] text-[12.5px] font-semibold leading-[1.25] tracking-[-0.013em] text-[var(--ba-navy)] sm:text-[14.5px]">
          {t("landing.hero.activeTracking")}
        </b>
      </div>

      <div
        className="ba-glass ba-rise absolute left-0 top-4.5 z-[4] flex items-center gap-[11px] rounded-[16px] !bg-white/[0.92] px-[11px] py-[9px] sm:left-[-5px] sm:top-[34px] sm:rounded-[18px] sm:py-3 sm:pl-3 sm:pr-[15px]"
        style={revealDelay(5)}
        data-depth="26"
      >
        <span className="flex gap-[5px]" aria-hidden="true">
          {SAFE_LETTERS.map((letter) => (
            <i
              key={letter}
              className={`grid h-[24px] w-[24px] place-items-center rounded-[8px] font-[family-name:var(--ba-display)] text-[12px] font-bold not-italic text-white sm:h-[28px] sm:w-[28px] sm:text-[13.5px] ${
                letter === "F"
                  ? "bg-[linear-gradient(150deg,var(--ba-wine-2),var(--ba-wine))]"
                  : "bg-[linear-gradient(150deg,#3d61c8,var(--ba-blue))]"
              }`}
            >
              {letter}
            </i>
          ))}
        </span>
        <b className="hidden whitespace-nowrap font-[family-name:var(--ba-display)] text-[13px] font-semibold tracking-[-0.01em] text-[var(--ba-navy)] sm:block">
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

      <div className="ba-wrap relative z-[2] grid items-center gap-[36px] pb-11 pt-[92px] sm:pb-15 lg:min-h-[min(100svh,790px)] lg:grid-cols-[1.02fr_1fr] lg:gap-[clamp(30px,4.2vw,64px)] lg:pt-[110px]">
        <div className="max-w-[620px]">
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

          <p className="ba-lead ba-rise mt-4.5 max-w-[500px] sm:mt-6" style={revealDelay(1)}>
            {t("landing.hero.sub1")} {t("landing.hero.sub2")} {t("landing.hero.sub3")}
          </p>

          <div className="ba-rise mt-6.5 flex flex-col gap-2.5 sm:mt-8 sm:flex-row sm:flex-wrap sm:gap-3" style={revealDelay(2)}>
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
