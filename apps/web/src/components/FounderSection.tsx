"use client";

import Image from "next/image";
import { Award, Brain, Globe, Shield } from "lucide-react";

import leandroPhoto from "@/assets/leandro-palestra.jpg";
import { useLanguage } from "@/i18n";
import BrandCta from "./brand/BrandCta";
import Eyebrow from "./brand/Eyebrow";
import MeshBackground from "./brand/MeshBackground";
import { revealDelay } from "./brand/revealDelay";

const CREDENTIALS = [
  { key: "safe", icon: Shield, chip: "bg-[linear-gradient(150deg,#4a6dd0,var(--ba-blue)_60%,#172f7d)]" },
  { key: "eei", icon: Brain, chip: "bg-[linear-gradient(150deg,var(--ba-wine-2),var(--ba-wine)_60%,#5e1621)]" },
  { key: "presence", icon: Globe, chip: "bg-[linear-gradient(150deg,#2b3f7d,var(--ba-navy)_60%,#081333)]" },
] as const;

const FounderPortrait = () => {
  const { t } = useLanguage();

  return (
    <div className="relative mx-auto max-w-[420px] lg:mx-0 lg:max-w-none lg:pl-[72px]" data-tilt-stage>
      <figure className="ba-glass ba-rv-scale m-0 rounded-[30px] p-2 shadow-[var(--ba-shadow-lg)] sm:rounded-[38px] sm:p-3">
        <div className="relative aspect-[4/5] overflow-hidden rounded-[23px] sm:rounded-[28px]">
          <Image
            src={leandroPhoto}
            alt={`Leandro Ribeiro, ${t("landing.founder.founderTitle")}`}
            fill
            sizes="(max-width: 1023px) 420px, 40vw"
            className="object-cover object-[50%_15%]"
          />
          <div className="absolute inset-0 bg-[linear-gradient(180deg,transparent_52%,rgba(6,15,42,0.78))]" />
          <figcaption className="ba-glass absolute inset-x-3 bottom-3 rounded-[18px] !bg-white/[0.92] px-4 py-3.5 sm:inset-x-4 sm:bottom-4 sm:rounded-[22px] sm:px-5 sm:py-4">
            <h3 className="ba-h3 m-0 text-[19px] text-[var(--ba-navy)] sm:text-[23px]">Leandro Ribeiro</h3>
            <span className="mt-0.5 block text-[13px] font-semibold text-[var(--ba-wine)] sm:text-[14px]">{t("landing.founder.founderTitle")}</span>
          </figcaption>
        </div>
      </figure>

      {/* Desktop: as credenciais flutuam sobre a borda da foto */}
      <ul className="absolute left-0 top-10 z-[3] m-0 hidden list-none flex-col gap-3 p-0 lg:flex" data-depth="24">
        {CREDENTIALS.map(({ key, icon: Icon, chip }, index) => (
          <li key={key} className="ba-rv" style={revealDelay(2 + index)}>
            <span className="ba-glass flex w-fit max-w-[224px] items-center gap-3 rounded-[18px] !bg-white/[0.92] py-2.5 pl-2.5 pr-4">
              <span className={`grid h-10 w-10 flex-none place-items-center rounded-xl text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.35)] ${chip}`}>
                <Icon className="h-5 w-5" aria-hidden="true" />
              </span>
              <b className="font-[family-name:var(--ba-display)] text-[14px] font-semibold leading-[1.2] tracking-[-0.015em] text-[var(--ba-navy)]">
                {t(`landing.founder.credentials.${key}`)}
              </b>
            </span>
          </li>
        ))}
      </ul>

      {/* Celular: as mesmas credenciais em linha, abaixo da foto */}
      <ul className="m-0 mt-4 flex list-none flex-wrap justify-center gap-2 p-0 lg:hidden">
        {CREDENTIALS.map(({ key, icon: Icon }) => (
          <li key={key} className="ba-glass flex items-center gap-2 rounded-full !bg-white/[0.8] py-2 pl-2.5 pr-3.5 text-[12.5px] font-semibold text-[var(--ba-navy)]">
            <Icon className="h-4 w-4 flex-none text-[var(--ba-blue)]" aria-hidden="true" />
            {t(`landing.founder.credentials.${key}`)}
          </li>
        ))}
      </ul>
    </div>
  );
};

const FounderSection = () => {
  const { t } = useLanguage();
  const bold = "font-semibold text-[var(--ba-navy)]";

  return (
    <section className="relative isolate py-[clamp(72px,9vw,128px)]" aria-labelledby="autoridade-title">
      <MeshBackground
        blobs={["b1", "b3"]}
        className="[mask-image:linear-gradient(180deg,transparent,#000_14%,#000_86%,transparent)] [&_.ba-b1]:!top-[-4vw] [&_.ba-b1]:!opacity-70 [&_.ba-b3]:!left-auto [&_.ba-b3]:!right-[-8vw] [&_.ba-b3]:!top-[45%] [&_.ba-b3]:!opacity-30"
      />

      <div className="ba-wrap relative z-[2]">
        <header className="mx-auto mb-12 max-w-[900px] text-center sm:mb-16">
          <Eyebrow>{t("landing.founder.badge")}</Eyebrow>
          <h2 id="autoridade-title" className="ba-h2 ba-rv mt-6 text-balance text-[var(--ba-navy)]" style={revealDelay(1)}>
            {t("landing.founder.title1")}{" "}
            <span className="ba-serif ba-grad-text text-[1.12em] leading-none">{t("landing.founder.title2")}</span>
          </h2>
        </header>

        <div className="grid items-center gap-10 lg:grid-cols-[1fr_1.1fr] lg:gap-[clamp(44px,6vw,92px)]">
          <FounderPortrait />

          <div>
            <p
              className="ba-rv m-0 font-[family-name:var(--ba-display)] text-[clamp(22px,2.3vw,32px)] font-medium leading-[1.25] tracking-[-0.03em] text-[var(--ba-navy)]"
              style={revealDelay(1)}
            >
              {t("landing.founder.lead")} <span className="ba-serif text-[1.16em] text-[var(--ba-wine)]">{t("landing.founder.leadBold")}</span>.
            </p>

            <div className="ba-lead mt-6 space-y-4">
              <p className="ba-rv m-0" style={revealDelay(2)}>
                <strong className={bold}>Leandro Ribeiro</strong> {t("landing.founder.p1")}
              </p>
              <p className="ba-rv m-0" style={revealDelay(3)}>
                {t("landing.founder.p2Before")} <strong className={bold}>{t("landing.founder.p2Bold1")}</strong>
                {t("landing.founder.p2Mid")} <strong className={bold}>{t("landing.founder.p2Bold2")}</strong> {t("landing.founder.p2And")}{" "}
                <strong className={bold}>{t("landing.founder.p2Bold3")}</strong>
                {t("landing.founder.p2End")}
              </p>
            </div>

            <p className="ba-glass ba-rv mb-0 mt-6 rounded-[22px] p-5 text-[15.5px] leading-[1.6] text-[var(--ba-ink-2)] sm:p-6" style={revealDelay(4)}>
              {t("landing.founder.highlightBoxBefore")}
              <strong className="font-semibold text-[var(--ba-wine)]">{t("landing.brandName")}</strong>, {t("landing.founder.highlightBoxAfter")}
            </p>

            <div className="ba-rv mt-6 flex items-center gap-4" style={revealDelay(4)}>
              <span className="grid h-12 w-12 flex-none place-items-center rounded-2xl bg-[linear-gradient(150deg,var(--ba-wine-2),var(--ba-wine)_60%,#5e1621)] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.35),0_12px_24px_-10px_rgba(144,36,52,0.7)]">
                <Award className="h-[22px] w-[22px]" aria-hidden="true" />
              </span>
              <p className="m-0 text-[15px] font-medium leading-[1.4] text-[var(--ba-ink-2)]">
                {t("landing.founder.recognition1")}
                <span className="block font-semibold text-[var(--ba-wine)]">{t("landing.founder.recognition2")}</span>
              </p>
            </div>

            <div className="ba-rv mt-8" style={revealDelay(5)}>
              <BrandCta className="max-sm:w-full">{t("landing.founder.cta")}</BrandCta>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};

export default FounderSection;
