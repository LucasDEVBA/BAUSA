"use client";

import { memo, type ReactNode } from "react";
import Image, { type StaticImageData } from "next/image";
import { Fingerprint, GraduationCap, Trophy, Wallet, type LucideIcon } from "lucide-react";

import athletePhoto from "@/assets/athlete-isadora.jpeg";
import campusVisitPhoto from "@/assets/thumb-holyCross.jpg";
import { useLanguage } from "@/i18n";
import BrandCta from "./brand/BrandCta";
import Eyebrow from "./brand/Eyebrow";
import MeshBackground from "./brand/MeshBackground";
import RegisteredText from "./brand/RegisteredText";
import { revealDelay } from "./brand/revealDelay";

type PillarKey = "s" | "a" | "f" | "e";
type PillarTone = "light" | "dark";

interface Pillar {
  key: PillarKey;
  icon: LucideIcon;
  tone: PillarTone;
  surface: string;
  photo?: { src: StaticImageData; framing: string };
}

const PILLARS: Pillar[] = [
  {
    key: "s",
    icon: Fingerprint,
    tone: "dark",
    surface: "bg-[var(--ba-navy-2)] shadow-[var(--ba-shadow)]",
    photo: { src: campusVisitPhoto, framing: "object-[50%_38%] group-hover:scale-105" },
  },
  { key: "a", icon: GraduationCap, tone: "light", surface: "ba-glass" },
  {
    key: "f",
    icon: Wallet,
    tone: "dark",
    surface:
      "shadow-[var(--ba-shadow),inset_0_1px_0_rgba(255,255,255,0.18)] [background:radial-gradient(120%_90%_at_100%_0%,rgba(71,107,192,0.75)_0%,rgba(71,107,192,0)_55%),radial-gradient(90%_80%_at_0%_110%,rgba(144,36,52,0.75)_0%,rgba(144,36,52,0)_60%),linear-gradient(160deg,#13296b,var(--ba-navy-2))]",
  },
  {
    key: "e",
    icon: Trophy,
    tone: "dark",
    surface: "bg-[var(--ba-navy-2)] shadow-[var(--ba-shadow)]",
    // Zoom na atleta: deixa o nome impresso no pôster fora do quadro
    photo: { src: athletePhoto, framing: "origin-[97%_36%] scale-[1.75] object-[50%_34%] group-hover:scale-[1.82]" },
  },
];

const LETTER_CLASS: Record<PillarTone, string> = {
  dark: "bg-white/[0.14] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.4),inset_0_0_0_1px_rgba(255,255,255,0.2)] backdrop-blur-[14px]",
  light:
    "bg-[linear-gradient(150deg,#4a6dd0,var(--ba-blue)_60%,#172f7d)] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.4),0_12px_24px_-10px_rgba(31,63,163,0.7)]",
};

interface PillarCardProps {
  pillar: Pillar;
  order: number;
  title: string;
  children: ReactNode;
}

const PillarCard = ({ pillar, order, title, children }: PillarCardProps) => {
  const { key, icon: Icon, tone, surface, photo } = pillar;
  const isDark = tone === "dark";

  return (
    <div className="ba-rv" style={revealDelay(order)}>
      <article
        className={`group relative flex h-full min-h-[244px] flex-col justify-between overflow-hidden rounded-[20px] p-4 transition-[transform,box-shadow] duration-700 [transition-timing-function:var(--ba-ease)] hover:shadow-[var(--ba-shadow-lg)] sm:min-h-[296px] sm:rounded-[26px] sm:p-5.5 lg:min-h-[344px] ${surface} ${isDark ? "text-white" : ""}`}
        data-tilt
      >
        {photo && (
          <>
            <Image
              src={photo.src}
              alt=""
              fill
              sizes="(max-width: 1023px) 80vw, 40vw"
              className={`object-cover transition-transform duration-[1200ms] [transition-timing-function:var(--ba-ease)] ${photo.framing}`}
            />
            <div className="absolute inset-0 bg-[linear-gradient(180deg,rgba(10,26,69,0.35)_0%,rgba(10,26,69,0.25)_30%,rgba(10,26,69,0.92)_78%)]" />
          </>
        )}
        <div className="relative z-[2] flex items-center justify-between gap-3">
          <span
            aria-hidden="true"
            className={`grid h-11 w-11 flex-none place-items-center rounded-[14px] font-[family-name:var(--ba-display)] text-[22px] font-extrabold tracking-[-0.035em] sm:h-[52px] sm:w-[52px] sm:text-[26px] ${LETTER_CLASS[tone]}`}
          >
            {key.toUpperCase()}
          </span>
          <Icon className={`h-[19px] w-[19px] sm:h-5.5 sm:w-5.5 ${isDark ? "text-white/80" : "text-[var(--ba-blue-2)]"}`} aria-hidden="true" />
        </div>
        <div className="relative z-[2] mt-7">
          <h3 className={`ba-h3 mb-[7px] text-[17.5px] sm:text-[23px] ${isDark ? "" : "text-[var(--ba-navy)]"}`}>{title}</h3>
          <p className={`m-0 text-[13px] leading-[1.5] sm:text-[14.5px] ${isDark ? "text-white/[0.88]" : "text-[var(--ba-ink-2)]"}`}>
            {children}
          </p>
        </div>
      </article>
    </div>
  );
};

const SAFEMethodSection = memo(() => {
  const { t } = useLanguage();

  return (
    <section className="relative isolate ba-section" aria-labelledby="metodo-title">
      <MeshBackground
        blobs={["b1", "b3"]}
        className="[mask-image:linear-gradient(180deg,transparent,#000_14%,#000_86%,transparent)] [&_.ba-b1]:!left-auto [&_.ba-b1]:!right-[-20vw] [&_.ba-b1]:!top-0 [&_.ba-b1]:!opacity-60 [&_.ba-b3]:!left-[-8vw] [&_.ba-b3]:!top-[40%] [&_.ba-b3]:!opacity-35"
      />

      <div className="ba-wrap relative z-[2]">
        <header className="mx-auto mb-9.5 max-w-[770px] text-center sm:mb-12.5">
          <Eyebrow>{t("landing.safeMethod.badge")}</Eyebrow>
          <p className="ba-rv mb-0 mt-4.5 text-[13.5px] font-medium text-[var(--ba-ink-3)] sm:text-[15.5px]" style={revealDelay(1)}>
            {t("landing.safeMethod.subtitle")}
          </p>
          <h2 id="metodo-title" className="ba-display ba-title-lg ba-rv mb-0 mt-2.5 text-[var(--ba-navy)]" style={revealDelay(1)}>
            {t("landing.safeMethod.heading")}{" "}
            <span className="ba-grad-text whitespace-nowrap">
              <RegisteredText text="S.A.F.E.®" />
            </span>
          </h2>
          <p className="ba-rv mb-0 mt-[15px]" style={revealDelay(2)}>
            <span className="ba-serif text-[clamp(24px,2.67vw,36px)] leading-[1.12] text-[var(--ba-wine)]">{t("landing.safeMethod.criteriaLine")}</span>
          </p>
          <p className="ba-lead ba-rv mx-auto mb-0 mt-3.5 text-balance max-w-[530px]" style={revealDelay(3)}>
            {t("landing.safeMethod.desc1")} {t("landing.safeMethod.desc2")}
          </p>
        </header>

        <div className="grid grid-cols-2 gap-[11px] sm:gap-[15px] lg:grid-cols-4">
          {PILLARS.map((pillar, index) => (
            <PillarCard key={pillar.key} pillar={pillar} order={index + 1} title={t(`landing.safeMethod.pillars.${pillar.key}.title`)}>
              {t(`landing.safeMethod.pillars.${pillar.key}.description`)}
            </PillarCard>
          ))}
        </div>

        {/* Fecho do método */}
        <div
          className="ba-rv relative mt-[11px] flex flex-col items-start gap-6 overflow-hidden rounded-[20px] px-5.5 py-7 text-white shadow-[0_30px_70px_-28px_rgba(144,36,52,0.6),inset_0_1px_0_rgba(255,255,255,0.25)] [background:linear-gradient(120deg,var(--ba-wine)_0%,#6d2350_38%,var(--ba-blue)_100%)] sm:mt-[15px] sm:rounded-[26px] sm:px-8.5 sm:py-9 lg:flex-row lg:items-center lg:justify-between lg:gap-11"
          style={revealDelay(2)}
        >
          <div aria-hidden="true" className="ba-lines opacity-70" />
          <p className="ba-quote relative m-0 max-w-[640px]">
            {t("landing.safeMethod.closingBefore")} <span className="ba-serif text-[1.14em]">{t("landing.safeMethod.closingBold")}</span>
            {t("landing.safeMethod.closingAfter")}
          </p>
          <BrandCta variant="light" className="relative flex-none max-sm:w-full">
            {t("landing.safeMethod.cta")}
          </BrandCta>
        </div>
      </div>
    </section>
  );
});

SAFEMethodSection.displayName = "SAFEMethodSection";

export default SAFEMethodSection;
