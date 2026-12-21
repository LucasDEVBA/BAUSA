"use client";

import { memo } from "react";
import Image from "next/image";
import { ArrowRight, Compass, Target } from "lucide-react";

import logoWhite from "@/assets/logo-white.png";
import { useLanguage } from "@/i18n";
import Eyebrow from "./brand/Eyebrow";
import MeshBackground from "./brand/MeshBackground";
import RegisteredText from "./brand/RegisteredText";
import { revealDelay } from "./brand/revealDelay";

const CONCEPTS = [
  {
    key: "criteria",
    icon: Target,
    chip: "bg-[linear-gradient(150deg,#4a6dd0,var(--ba-blue)_60%,#172f7d)] shadow-[inset_0_1px_0_rgba(255,255,255,0.4),0_12px_24px_-10px_rgba(31,63,163,0.7)]",
    bar: "from-[var(--ba-blue-2)] to-[var(--ba-blue)]",
  },
  {
    key: "guidance",
    icon: Compass,
    chip: "bg-[linear-gradient(150deg,var(--ba-wine-2),var(--ba-wine)_60%,#5e1621)] shadow-[inset_0_1px_0_rgba(255,255,255,0.35),0_12px_24px_-10px_rgba(144,36,52,0.7)]",
    bar: "from-[var(--ba-wine-2)] to-[var(--ba-wine)]",
  },
  {
    key: "vision",
    icon: ArrowRight,
    chip: "bg-[linear-gradient(150deg,#2b3f7d,var(--ba-navy)_60%,#081333)] shadow-[inset_0_1px_0_rgba(255,255,255,0.3),0_12px_24px_-10px_rgba(15,35,87,0.7)]",
    bar: "from-[var(--ba-blue)] to-[var(--ba-wine)]",
  },
] as const;

/** A marca em órbita: critério, orientação e visão girando em torno do mesmo centro. */
const EmblemStage = () => (
  <div className="relative mx-auto h-[190px] w-full max-w-[400px] sm:h-[270px] md:max-w-none" data-tilt-stage>
    <div
      className="absolute inset-0 overflow-hidden rounded-[20px] shadow-[var(--ba-shadow-lg),inset_0_1px_0_rgba(255,255,255,0.18)] [background:radial-gradient(90%_70%_at_85%_0%,rgba(71,107,192,0.7)_0%,rgba(71,107,192,0)_60%),radial-gradient(80%_60%_at_0%_100%,rgba(144,36,52,0.6)_0%,rgba(144,36,52,0)_62%),linear-gradient(165deg,#13296b,var(--ba-navy-2))] sm:rounded-[24px]"
      data-depth="6"
    >
      <div className="ba-lines" />
      <div className="ba-glow left-1/2 top-1/2 h-[280px] w-[280px] -translate-x-1/2 -translate-y-1/2 bg-[rgba(120,150,235,0.35)]" />
      <div className="absolute left-1/2 top-1/2" aria-hidden="true">
        <div className="absolute h-[224px] w-[224px] -translate-x-1/2 -translate-y-1/2 sm:h-[300px] sm:w-[300px]">
          <div className="h-full w-full animate-[spin_60s_linear_infinite] rounded-full border border-white/[0.08]">
            <span className="absolute left-1/2 top-[-4px] h-2 w-2 -translate-x-1/2 rounded-full bg-[#f0b1bb] shadow-[0_0_14px_3px_rgba(240,177,187,0.6)]" />
          </div>
        </div>
        <div className="absolute h-[166px] w-[166px] -translate-x-1/2 -translate-y-1/2 sm:h-[222px] sm:w-[222px]">
          <div className="h-full w-full animate-[spin_40s_linear_infinite_reverse] rounded-full border border-dashed border-white/[0.16]">
            <span className="absolute bottom-[-4px] left-1/2 h-2 w-2 -translate-x-1/2 rounded-full bg-[#b8caf7] shadow-[0_0_14px_3px_rgba(184,202,247,0.6)]" />
          </div>
        </div>
      </div>
    </div>
    <div className="absolute left-1/2 top-1/2 z-[2] -translate-x-1/2 -translate-y-1/2">
      <div data-depth="18">
        <div className="ba-glass-dark ba-float-a grid h-[108px] w-[108px] place-items-center rounded-full sm:h-[142px] sm:w-[142px]">
          <Image src={logoWhite} alt="Bolsa Atleta USA" sizes="108px" className="h-auto w-[82px] sm:w-[108px]" />
        </div>
      </div>
    </div>
  </div>
);

const WhatIsEEISection = memo(() => {
  const { t } = useLanguage();

  return (
    <section
      id="o-que-e"
      className="relative isolate scroll-mt-16 ba-section"
      aria-labelledby="o-que-e-title"
    >
      <MeshBackground
        blobs={["b2", "b4"]}
        className="[mask-image:linear-gradient(180deg,transparent,#000_14%,#000_86%,transparent)] [&_.ba-b2]:!opacity-40 [&_.ba-b4]:!opacity-70"
      />

      <div className="ba-wrap relative z-[2]">
        {/* Marca + título, lado a lado */}
        <div className="grid items-center gap-6 md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] md:gap-[clamp(32px,4.4vw,64px)]">
          <div className="ba-rv-scale">
            <EmblemStage />
          </div>
          <div>
            <Eyebrow>{t("landing.whatIsEEI.badge")}</Eyebrow>
            <h2 id="o-que-e-title" className="ba-h2 ba-rv mt-4 text-[var(--ba-navy)]" style={revealDelay(1)}>
              {t("landing.whatIsEEI.title1")}{" "}
              <span className="ba-serif ba-grad-text block pb-[0.06em] text-[1.12em] leading-[1.02]">
                <RegisteredText text={t("landing.whatIsEEI.title2")} />
              </span>
            </h2>
          </div>
        </div>

        {/* Definição */}
        <div className="ba-glass ba-rv mt-7 overflow-hidden rounded-[20px] sm:mt-9 sm:rounded-[24px]" style={revealDelay(1)}>
          <div className="grid gap-4 px-5 py-6 sm:px-8 sm:py-8 lg:grid-cols-[1.15fr_1fr] lg:gap-10 lg:px-9">
            <p className="ba-statement m-0 text-[var(--ba-ink)]">
              {t("landing.whatIsEEI.p1Before")}
              <strong className="font-semibold text-[var(--ba-blue)]">{t("landing.eeiName")}</strong> {t("landing.whatIsEEI.p1After")}
            </p>
            <p className="ba-lead m-0 lg:border-l lg:border-[var(--ba-stroke)] lg:pl-10">
              {t("landing.whatIsEEI.p2Before")}{" "}
              <strong className="font-semibold text-[var(--ba-wine)]">{t("landing.whatIsEEI.p2Bold")}</strong>
              {t("landing.whatIsEEI.p2After")}
            </p>
          </div>

          <ul className="m-0 grid list-none grid-cols-3 border-t border-[var(--ba-stroke)] p-0">
            {CONCEPTS.map(({ key, icon: Icon, chip, bar }, index) => (
              <li
                key={key}
                className="ba-rv group relative flex flex-col items-center gap-2 px-2 py-4 text-center [&:not(:first-child)]:border-l [&:not(:first-child)]:border-[var(--ba-stroke)] sm:flex-row sm:justify-center sm:gap-3 sm:py-5"
                style={revealDelay(2 + index)}
              >
                <span
                  className={`grid h-9 w-9 flex-none place-items-center rounded-[11px] text-white transition-transform duration-500 [transition-timing-function:var(--ba-ease)] group-hover:-rotate-6 group-hover:scale-110 sm:h-10 sm:w-10 sm:rounded-xl ${chip}`}
                >
                  <Icon className="h-4 w-4 sm:h-[18px] sm:w-[18px]" aria-hidden="true" />
                </span>
                <span className="ba-h3 text-[13.5px] text-[var(--ba-navy)] sm:text-[17px]">{t(`landing.whatIsEEI.${key}`)}</span>
                {/* A barra "desenha" depois que o item aparece: ritmo de leitura 1, 2, 3 */}
                <span
                  aria-hidden="true"
                  className={`absolute inset-x-0 bottom-0 h-[3px] origin-left scale-x-0 bg-gradient-to-r transition-transform duration-[1200ms] [transition-timing-function:var(--ba-ease)] group-data-[in]:scale-x-100 motion-reduce:scale-x-100 ${bar}`}
                  style={{ transitionDelay: `${600 + index * 220}ms` }}
                />
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
});

WhatIsEEISection.displayName = "WhatIsEEISection";

export default WhatIsEEISection;
