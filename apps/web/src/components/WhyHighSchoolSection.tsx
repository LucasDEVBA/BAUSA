"use client";

import { memo, useState, useEffect, useCallback, useMemo } from "react";
import { Building2, Check, ChevronRight, Eye, GraduationCap, TrendingUp, type LucideIcon } from "lucide-react";
import useEmblaCarousel from "embla-carousel-react";
import { motion, AnimatePresence } from "framer-motion";

import { useLanguage } from "@/i18n";
import Eyebrow from "./brand/Eyebrow";
import MeshBackground from "./brand/MeshBackground";
import { revealDelay } from "./brand/revealDelay";

interface Highlight {
  icon: LucideIcon;
  title: string;
  subtitle?: string;
  topics: string[];
}

const CarouselDots = ({ count, active }: { count: number; active: number }) => (
  <div className="mt-6 flex justify-center gap-2 md:hidden">
    {Array.from({ length: count }).map((_, i) => (
      <div
        key={i}
        className={`h-1.5 rounded-full transition-all duration-300 ${
          i === active ? "w-6 bg-[linear-gradient(90deg,var(--ba-blue),var(--ba-wine))]" : "w-1.5 bg-[rgba(31,63,163,0.22)]"
        }`}
      />
    ))}
  </div>
);

// Dois azuis e dois bordôs alternados, como nos cartões da versão atual
const ICON_CHIP = [
  "bg-[linear-gradient(150deg,#4a6dd0,var(--ba-blue)_60%,#172f7d)] shadow-[inset_0_1px_0_rgba(255,255,255,0.4),0_12px_24px_-10px_rgba(31,63,163,0.7)]",
  "bg-[linear-gradient(150deg,var(--ba-wine-2),var(--ba-wine)_60%,#5e1621)] shadow-[inset_0_1px_0_rgba(255,255,255,0.35),0_12px_24px_-10px_rgba(144,36,52,0.7)]",
];

const FEATURED_SURFACE =
  "text-white shadow-[var(--ba-shadow-lg),inset_0_1px_0_rgba(255,255,255,0.18)] [background:radial-gradient(110%_80%_at_100%_0%,rgba(71,107,192,0.65)_0%,rgba(71,107,192,0)_55%),radial-gradient(90%_70%_at_0%_110%,rgba(144,36,52,0.7)_0%,rgba(144,36,52,0)_60%),linear-gradient(165deg,#13296b,var(--ba-navy-2))]";

/** Destaca o percentual da frase ("96%") sem mudar o texto nem a ordem dele em cada idioma. */
const HighlightedStat = ({ text }: { text: string }) => {
  const [before, stat, after] = text.split(/(\d+%)/);
  if (!stat) return <>{text}</>;
  return (
    <>
      {before}
      <strong className="ba-grad-text-dark mr-1 inline-block font-[family-name:var(--ba-display)] text-[2.9em] font-bold leading-[0.95] tracking-[-0.05em]">{stat}</strong>
      {after}
    </>
  );
};

const HighlightCard = ({ item, index }: { item: Highlight; index: number }) => {
  const { icon: Icon, title, subtitle, topics } = item;
  const featured = Boolean(subtitle);

  return (
    <article
      className={`h-full rounded-[26px] p-6 transition-[transform,box-shadow] duration-700 [transition-timing-function:var(--ba-ease)] sm:rounded-[30px] sm:p-7 ${
        featured ? FEATURED_SURFACE : "ba-glass !bg-white/[0.74]"
      }`}
      data-tilt
    >
      <span
        className={`mb-5 grid h-12 w-12 place-items-center rounded-2xl text-white ${
          featured
            ? "bg-white/[0.14] shadow-[inset_0_1px_0_rgba(255,255,255,0.4),inset_0_0_0_1px_rgba(255,255,255,0.2)]"
            : ICON_CHIP[index % ICON_CHIP.length]
        }`}
      >
        <Icon className="h-[22px] w-[22px]" aria-hidden="true" />
      </span>
      <h3 className={`ba-h3 m-0 text-[clamp(20px,1.7vw,24px)] ${featured ? "" : "text-[var(--ba-navy)]"}`}>{title}</h3>
      {subtitle && (
        <p className="mb-0 mt-4 border-l-2 border-[#f0b1bb] pl-4 text-[14px] font-medium leading-[1.5] text-white/90">
          <HighlightedStat text={subtitle} />
        </p>
      )}
      <ul className="m-0 mt-5 list-none space-y-3 p-0">
        {topics.map((topic) => (
          <li key={topic} className="flex items-start gap-3">
            <span
              className={`mt-px grid h-[22px] w-[22px] flex-none place-items-center rounded-full ${
                featured ? "bg-white/[0.14] text-white" : "bg-[rgba(31,63,163,0.09)] text-[var(--ba-blue)]"
              }`}
            >
              <Check className="h-3 w-3" strokeWidth={3} aria-hidden="true" />
            </span>
            <span className={`text-[14.5px] leading-[1.5] ${featured ? "text-white/[0.86]" : "text-[var(--ba-ink-2)]"}`}>{topic}</span>
          </li>
        ))}
      </ul>
    </article>
  );
};

const WhyHighSchoolSection = memo(() => {
  const { t } = useLanguage();
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [showHint, setShowHint] = useState(true);

  const highlights = useMemo<Highlight[]>(() => [
    {
      icon: GraduationCap,
      title: t("landing.whyHighSchool.highlights.academic.title"),
      topics: [
        t("landing.whyHighSchool.highlights.academic.topic0"),
        t("landing.whyHighSchool.highlights.academic.topic1"),
        t("landing.whyHighSchool.highlights.academic.topic2"),
      ],
    },
    {
      icon: TrendingUp,
      title: t("landing.whyHighSchool.highlights.athletic.title"),
      topics: [
        t("landing.whyHighSchool.highlights.athletic.topic0"),
        t("landing.whyHighSchool.highlights.athletic.topic1"),
        t("landing.whyHighSchool.highlights.athletic.topic2"),
      ],
    },
    {
      icon: Building2,
      title: t("landing.whyHighSchool.highlights.adaptation.title"),
      topics: [
        t("landing.whyHighSchool.highlights.adaptation.topic0"),
        t("landing.whyHighSchool.highlights.adaptation.topic1"),
        t("landing.whyHighSchool.highlights.adaptation.topic2"),
      ],
    },
    {
      icon: Eye,
      title: t("landing.whyHighSchool.highlights.visibility.title"),
      subtitle: t("landing.whyHighSchool.highlights.visibility.subtitle"),
      topics: [
        t("landing.whyHighSchool.highlights.visibility.topic0"),
        t("landing.whyHighSchool.highlights.visibility.topic1"),
      ],
    },
  ], [t]);

  const [emblaRef, emblaApi] = useEmblaCarousel({
    align: "start",
    containScroll: "trimSnaps",
    loop: false,
    skipSnaps: false,
    // dragFree: momentum/inércia — scroll mais fluído no mobile
    dragFree: true,
    dragThreshold: 10,
  });

  const onSelect = useCallback(() => {
    if (!emblaApi) return;
    setSelectedIndex(emblaApi.selectedScrollSnap());
  }, [emblaApi]);

  useEffect(() => {
    if (!emblaApi) return;
    emblaApi.on("select", onSelect);
    emblaApi.on("pointerDown", () => setShowHint(false));
    onSelect();
    return () => {
      emblaApi.off("select", onSelect);
    };
  }, [emblaApi, onSelect]);

  useEffect(() => {
    const timer = setTimeout(() => setShowHint(false), 4000);
    return () => clearTimeout(timer);
  }, []);

  return (
    <section className="relative isolate py-[clamp(72px,9vw,128px)]" aria-labelledby="high-school-title">
      <MeshBackground
        blobs={["b2", "b3", "b4"]}
        className="[mask-image:linear-gradient(180deg,transparent,#000_14%,#000_86%,transparent)] [&_.ba-b2]:!opacity-40 [&_.ba-b3]:!left-[-10vw] [&_.ba-b3]:!top-[42%] [&_.ba-b3]:!opacity-30"
      />

      <div className="ba-wrap relative z-[2]">
        <header className="mx-auto mb-10 max-w-[860px] text-center sm:mb-14">
          <Eyebrow>{t("landing.whyHighSchool.badge")}</Eyebrow>
          <p className="ba-rv mb-0 mt-5 text-[14px] font-semibold text-[var(--ba-wine)] sm:text-base" style={revealDelay(1)}>
            {t("landing.whyHighSchool.tagline")}
          </p>
          <h2 id="high-school-title" className="ba-h2 ba-rv mb-0 mt-3 text-[var(--ba-navy)]" style={revealDelay(1)}>
            {t("landing.whyHighSchool.title1")}{" "}
            <span className="ba-serif ba-grad-text text-[1.14em] leading-none">{t("landing.whyHighSchool.title2")}</span>
          </h2>
          <p className="ba-lead ba-rv mx-auto mb-0 mt-5 text-balance max-w-[680px]" style={revealDelay(2)}>
            {t("landing.whyHighSchool.subtitle")}
          </p>
        </header>

        <div
          className="ba-glass ba-rv mb-4 grid gap-5 rounded-[26px] !bg-white/[0.74] px-6 py-8 sm:mb-5 sm:rounded-[34px] sm:px-10 sm:py-11 lg:grid-cols-[1.15fr_1fr] lg:gap-14 lg:px-14"
          style={revealDelay(1)}
        >
          <p className="m-0 font-[family-name:var(--ba-display)] text-[clamp(17.5px,1.6vw,22px)] font-medium leading-[1.48] tracking-[-0.018em] text-[var(--ba-ink)]">
            {t("landing.whyHighSchool.p1Before")}
            <strong className="font-semibold text-[var(--ba-blue)]">{t("landing.eeiName")}</strong> {t("landing.whyHighSchool.p1After")}
          </p>
          <p className="ba-lead m-0 !text-[clamp(15.5px,1.2vw,17px)] lg:border-l lg:border-[var(--ba-stroke)] lg:pl-14">
            {t("landing.whyHighSchool.p2Before")}{" "}
            <strong className="font-semibold text-[var(--ba-wine)]">{t("landing.whyHighSchool.p2Bold")}</strong> {t("landing.whyHighSchool.p2After")}
          </p>
        </div>

        {/* Desktop: os 4 pilares de uma vez */}
        <div className="hidden gap-5 md:grid md:grid-cols-2 xl:grid-cols-4">
          {highlights.map((item, index) => (
            <div key={item.title} className="ba-rv" style={revealDelay(index + 1)}>
              <HighlightCard item={item} index={index} />
            </div>
          ))}
        </div>

        {/* Mobile: carrossel com um pedaço do próximo cartão à mostra */}
        <div className="ba-rv -mx-[var(--ba-gutter)] md:hidden" style={revealDelay(1)}>
          <div className="overflow-x-clip px-[var(--ba-gutter)]" ref={emblaRef}>
            <div className="flex">
              {highlights.map((item, index) => (
                <div key={item.title} className="min-w-0 flex-[0_0_86%] pr-3">
                  <HighlightCard item={item} index={index} />
                </div>
              ))}
            </div>
          </div>

          <CarouselDots count={highlights.length} active={selectedIndex} />

          <AnimatePresence>
            {showHint && (
              <motion.div
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -5 }}
                className="mt-3 flex items-center justify-center gap-1.5 text-xs font-medium text-[var(--ba-ink-3)]"
              >
                <span>{t("landing.whyHighSchool.swipeHint")}</span>
                <motion.div animate={{ x: [0, 6, 0] }} transition={{ repeat: Infinity, duration: 1.5, ease: "easeInOut" }}>
                  <ChevronRight className="h-3.5 w-3.5" />
                </motion.div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
    </section>
  );
});

WhyHighSchoolSection.displayName = "WhyHighSchoolSection";

export default WhyHighSchoolSection;
