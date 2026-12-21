"use client";

import { memo } from "react";
import { Clock, Heart, Shield, Target, Users } from "lucide-react";

import { useLanguage } from "@/i18n";
import Eyebrow from "./brand/Eyebrow";
import MeshBackground from "./brand/MeshBackground";
import { revealDelay } from "./brand/revealDelay";

const FAMILY_ICONS = [Users, Target, Shield] as const;

/** Dois anéis entrelaçados: "nada é isolado" desenhado. */
const LinkedRings = () => (
  <svg
    className="pointer-events-none absolute left-1/2 top-1/2 h-[276px] w-[392px] -translate-x-1/2 -translate-y-1/2 opacity-35 sm:h-[384px] sm:w-[548px] sm:opacity-45"
    viewBox="0 0 420 300"
    fill="none"
    aria-hidden="true"
  >
    <defs>
      <linearGradient id="ba-ring-a" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#fff" stopOpacity="0.9" />
        <stop offset="1" stopColor="#fff" stopOpacity="0.1" />
      </linearGradient>
      <linearGradient id="ba-ring-b" x1="1" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#f0b1bb" stopOpacity="0.9" />
        <stop offset="1" stopColor="#b8caf7" stopOpacity="0.15" />
      </linearGradient>
    </defs>
    <circle cx="150" cy="150" r="120" stroke="url(#ba-ring-a)" strokeWidth="1.6" />
    <circle cx="270" cy="150" r="120" stroke="url(#ba-ring-b)" strokeWidth="1.6" />
    <circle cx="150" cy="150" r="78" stroke="#fff" strokeOpacity="0.18" strokeDasharray="3 7" />
    <circle cx="270" cy="150" r="78" stroke="#fff" strokeOpacity="0.18" strokeDasharray="3 7" />
  </svg>
);

const HowWeWorkSection = memo(() => {
  const { t } = useLanguage();

  return (
    <section className="relative isolate ba-section" aria-labelledby="como-atuamos-title">
      <MeshBackground
        blobs={["b2", "b4"]}
        className="[mask-image:linear-gradient(180deg,transparent,#000_14%,#000_86%,transparent)] [&_.ba-b2]:!left-[-12vw] [&_.ba-b2]:!right-auto [&_.ba-b2]:!opacity-35 [&_.ba-b4]:!left-auto [&_.ba-b4]:!right-[-10vw]"
      />

      <div className="ba-wrap relative z-[2]">
        <header className="mx-auto max-w-[730px] text-center">
          <Eyebrow>{t("landing.howWeWork.badge")}</Eyebrow>
          <h2 id="como-atuamos-title" className="ba-h2 ba-rv mt-5 text-[var(--ba-navy)]" style={revealDelay(1)}>
            {t("landing.howWeWork.title")}
          </h2>
          <p className="ba-lead ba-rv mx-auto mt-[17px] text-balance max-w-[660px]" style={revealDelay(2)}>
            {t("landing.howWeWork.subtitle1")} {t("landing.howWeWork.subtitle2")}{" "}
            <strong className="font-semibold text-[var(--ba-blue)]">{t("landing.howWeWork.methodName")}</strong>
            {t("landing.howWeWork.subtitle3")}
          </p>
        </header>

        {/* Filosofia: o momento de impacto da seção */}
        <div
          className="ba-rv-scale relative mt-[clamp(34px,3.9vw,52px)] overflow-hidden rounded-[24px] px-5.5 pb-11.5 pt-10 text-center text-white shadow-[0_40px_90px_-34px_rgba(144,36,52,0.6),inset_0_1px_0_rgba(255,255,255,0.25)] [background:linear-gradient(120deg,var(--ba-wine)_0%,#6d2350_36%,#2a3c9c_72%,var(--ba-blue)_100%)] sm:rounded-[32px] sm:pb-16 sm:pt-13 md:pb-[128px]"
          style={revealDelay(1)}
        >
          <div aria-hidden="true" className="ba-lines opacity-70" />
          <LinkedRings />
          <span className="ba-glass-dark relative inline-flex items-center gap-2 whitespace-nowrap rounded-full px-[13px] py-[7px] text-[11.5px] font-semibold tracking-[0.15em]">
            <span className="ba-pulse" aria-hidden="true" />
            {t("landing.howWeWork.philosophy.pill")}
          </span>
          <p className="ba-display ba-title-lg relative m-0 mt-5.5">
            {t("landing.howWeWork.philosophy.line1")}
            <span className="ba-serif mt-1 block text-[1.08em] font-normal leading-[1] text-white/95">{t("landing.howWeWork.philosophy.line2")}</span>
          </p>
        </div>

        {/* Os dois cartões sobem sobre a faixa */}
        <div className="relative z-[3] mt-[13px] grid gap-[13px] md:-mt-[78px] md:grid-cols-2 md:gap-[17px] md:px-[clamp(18px,3.1vw,48px)]">
          <div className="ba-rv" style={revealDelay(2)}>
            <article className="ba-glass flex h-full flex-col rounded-[22px] !bg-white/[0.9] p-5.5 transition-transform duration-700 [transition-timing-function:var(--ba-ease)] sm:rounded-[26px] sm:p-7" data-tilt>
              <div className="flex items-center gap-3.5">
                <span className="grid h-12.5 w-12.5 flex-none place-items-center rounded-[16px] bg-[linear-gradient(150deg,var(--ba-wine-2),var(--ba-wine)_60%,#5e1621)] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.35),0_14px_28px_-12px_rgba(144,36,52,0.75)]">
                  <Heart className="h-5.5 w-5.5" aria-hidden="true" />
                </span>
                <div>
                  <span className="text-[11.5px] font-semibold tracking-[0.13em] text-[var(--ba-wine)]">{t("landing.howWeWork.card1.tagline")}</span>
                  <h3 className="ba-h3 mt-[3px] text-[20px] sm:text-[23px] text-[var(--ba-navy)]">{t("landing.howWeWork.card1.title")}</h3>
                </div>
              </div>
              <p className="mb-5.5 mt-4.5 text-[15.5px] leading-[1.58] text-[var(--ba-ink-2)]">
                {t("landing.howWeWork.card1.bodyBefore")}{" "}
                <strong className="font-semibold text-[var(--ba-navy)]">{t("landing.howWeWork.card1.bodyBold")}</strong>
                {t("landing.howWeWork.card1.bodyAfter")}
              </p>
              <div className="mt-auto flex items-center gap-3.5 border-t border-[var(--ba-stroke)] pt-4.5">
                <div className="flex -space-x-2.5" aria-hidden="true">
                  {FAMILY_ICONS.map((Icon, index) => (
                    <span
                      key={index}
                      className="grid h-8 w-8 place-items-center rounded-full bg-white text-[var(--ba-blue)] shadow-[0_0_0_2px_#fff,0_0_0_3px_var(--ba-stroke),var(--ba-shadow-sm)]"
                    >
                      <Icon className="h-[15px] w-[15px]" />
                    </span>
                  ))}
                </div>
                <span className="text-[13.5px] font-semibold text-[var(--ba-ink-2)]">{t("landing.howWeWork.card1.footer")}</span>
              </div>
            </article>
          </div>

          <div className="ba-rv" style={revealDelay(3)}>
            <article
              className="relative flex h-full flex-col overflow-hidden rounded-[22px] p-5.5 text-white shadow-[var(--ba-shadow-lg),inset_0_1px_0_rgba(255,255,255,0.18)] transition-transform duration-700 [background:radial-gradient(110%_80%_at_100%_0%,rgba(71,107,192,0.6)_0%,rgba(71,107,192,0)_55%),linear-gradient(165deg,#13296b,var(--ba-navy-2))] [transition-timing-function:var(--ba-ease)] sm:rounded-[26px] sm:p-7"
              data-tilt
            >
              <div aria-hidden="true" className="ba-glow -right-10 -top-10 h-40 w-40 bg-[rgba(144,36,52,0.45)]" />
              <div className="relative flex items-center gap-3.5">
                <span className="grid h-12.5 w-12.5 flex-none place-items-center rounded-[16px] bg-white/[0.12] shadow-[inset_0_1px_0_rgba(255,255,255,0.4),inset_0_0_0_1px_rgba(255,255,255,0.2)] backdrop-blur-[14px]">
                  <Shield className="h-5.5 w-5.5" aria-hidden="true" />
                </span>
                <div>
                  <span className="text-[11.5px] font-semibold tracking-[0.13em] text-[#f0b1bb]">{t("landing.howWeWork.card2.tagline")}</span>
                  <h3 className="ba-h3 mt-[3px] text-[20px] sm:text-[23px]">{t("landing.howWeWork.card2.title")}</h3>
                </div>
              </div>
              <p className="relative mb-5.5 mt-4.5 text-[15.5px] leading-[1.58] text-white/[0.84]">
                {t("landing.howWeWork.card2.bodyBefore")}{" "}
                <strong className="font-semibold text-white">{t("landing.howWeWork.card2.bodyBold")}</strong>
                {t("landing.howWeWork.card2.bodyAfter")}
              </p>
              <div className="relative mt-auto flex min-h-[52px] flex-wrap items-center justify-between gap-[11px] border-t border-white/[0.12] pt-4.5">
                <span className="flex items-center gap-[9px] text-[13.5px] font-semibold text-white/[0.86]">
                  <Clock className="h-4 w-4 text-[#f0b1bb]" aria-hidden="true" />
                  {t("landing.howWeWork.card2.footerLabel")}
                </span>
                <span className="whitespace-nowrap rounded-full bg-[linear-gradient(135deg,var(--ba-wine-2),var(--ba-wine))] px-[11px] py-[5px] text-[11px] font-bold tracking-[0.13em] shadow-[inset_0_1px_0_rgba(255,255,255,0.3),0_8px_18px_-8px_rgba(144,36,52,0.8)]">
                  {t("landing.howWeWork.card2.footerBadge")}
                </span>
              </div>
            </article>
          </div>
        </div>
      </div>
    </section>
  );
});

HowWeWorkSection.displayName = "HowWeWorkSection";

export default HowWeWorkSection;
