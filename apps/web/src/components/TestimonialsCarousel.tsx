"use client";

import { motion, AnimatePresence } from "framer-motion";
import Image from "next/image";
import { ChevronRight } from "lucide-react";
import { useState, useEffect, useCallback } from "react";
import useEmblaCarousel from "embla-carousel-react";
import { useLanguage } from "@/i18n";
import logoSpire from "@/assets/logo-spireAcademy.png";
import logoMontverde from "@/assets/logo-montverdeAcademy.png";
import athleteIsadora from "@/assets/athlete-isadora.jpeg";
import logoBenfica from "@/assets/academys/logoBenficaCard.png";
import benjamin from "@/assets/benjamin.jpeg";
import athleteLiz from "@/assets/athlete-liz.jpeg";
import Eyebrow from "./brand/Eyebrow";
import { revealDelay } from "./brand/revealDelay";
import { CloseVideoButton, PlayBadge, PosterProgress, RecBadge } from "./brand/VideoPosterUi";

const videoTestimonials = [
  {
    id: "isadora",
    name: "Isadora Santiago",
    age: 16,
    school: "Montverde Academy",
    schoolLogo: logoMontverde,
    thumbnail: athleteIsadora,
    youtubeId: "P9QiMRW4dII",
  },
  {
    id: "Benjamin",
    name: "Benjamin Bertolucci",
    age: 15,
    school: "Spire Academy",
    schoolLogo: logoSpire,
    thumbnail: benjamin,
    youtubeId: "7iso2Aj0PuQ",
  },
  {
    id: "liz",
    name: "Liz Valverde",
    age: 15,
    school: "Benfica Residential Academy",
    schoolLogo: logoBenfica,
    thumbnail: athleteLiz,
    youtubeId: "arIURGPP828",
  },
];

interface TestimonialCardProps {
  testimonial: typeof videoTestimonials[0];
  isPlaying: boolean;
  onPlay: () => void;
  onClose: () => void;
}

const TestimonialCard = ({ testimonial, isPlaying, onPlay, onClose }: TestimonialCardProps) => {
  const { t } = useLanguage();
  const videoLabel = `${t("landing.testimonials.videoTitle")} ${testimonial.name}`;

  return (
    <article className="ba-glass-dark mx-auto w-full max-w-[280px] rounded-[30px] p-2 sm:max-w-[320px] md:max-w-[360px] md:rounded-[36px] md:p-2.5">
      <div className="relative aspect-[9/16] w-full overflow-hidden rounded-[23px] bg-[var(--ba-navy-2)] md:rounded-[27px]">
        {isPlaying ? (
          <>
            <iframe
              src={`https://www.youtube.com/embed/${testimonial.youtubeId}?autoplay=1&rel=0`}
              title={videoLabel}
              className="absolute inset-0 h-full w-full border-0"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
            />
            <CloseVideoButton label={t("landing.closeVideo")} onClose={onClose} />
          </>
        ) : (
          <button
            type="button"
            onClick={onPlay}
            aria-label={videoLabel}
            className="group absolute inset-0 block h-full w-full cursor-pointer text-left focus-visible:outline-3 focus-visible:-outline-offset-3 focus-visible:outline-white"
          >
            <Image
              src={testimonial.thumbnail}
              alt=""
              fill
              sizes="(max-width: 767px) 280px, 360px"
              className="object-cover transition-transform duration-700 [transition-timing-function:var(--ba-ease)] group-hover:scale-[1.04]"
            />
            <span aria-hidden="true" className="absolute inset-0 bg-[linear-gradient(180deg,rgba(10,26,69,0.2)_0%,rgba(10,26,69,0)_30%,rgba(10,26,69,0.9)_92%)]" />
            <span aria-hidden="true" className="absolute left-3.5 top-3.5">
              <RecBadge />
            </span>
            <PlayBadge className="absolute left-1/2 top-1/2 !h-16 !w-16 -translate-x-1/2 -translate-y-1/2" />

            <span className="absolute inset-x-3 bottom-3 block sm:inset-x-3.5 sm:bottom-3.5">
              <span aria-hidden="true" className="mb-3 block px-1">
                <PosterProgress start="45%" />
              </span>
              <span className="ba-glass flex items-center gap-3 rounded-[18px] !bg-white/[0.92] p-2.5 pl-3.5">
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-[family-name:var(--ba-display)] text-[14.5px] font-semibold leading-tight tracking-[-0.02em] text-[var(--ba-navy)]">
                    {testimonial.name}
                  </span>
                  <span className="mt-0.5 block text-[12px] font-medium text-[var(--ba-ink-3)]">
                    {testimonial.age} {t("landing.testimonials.ageSuffix")}
                  </span>
                </span>
                <span className="relative h-11 w-11 flex-none overflow-hidden rounded-xl bg-white shadow-[inset_0_0_0_1px_var(--ba-stroke),var(--ba-shadow-sm)]">
                  <Image src={testimonial.schoolLogo} alt={testimonial.school} fill sizes="44px" className="object-contain p-1.5" />
                </span>
              </span>
            </span>
          </button>
        )}
      </div>
    </article>
  );
};

// Leque: laterais inclinadas, a do meio à frente. No hover cada cartão se endireita
const DESKTOP_POSE = [
  "lg:translate-y-5 lg:-rotate-[2.5deg] lg:hover:rotate-0",
  "lg:-translate-y-3 lg:scale-[1.03]",
  "lg:translate-y-5 lg:rotate-[2.5deg] lg:hover:rotate-0",
];

const CarouselDots = ({ count, active }: { count: number; active: number }) => (
  <div className="mt-6 flex justify-center gap-2 md:hidden">
    {Array.from({ length: count }).map((_, i) => (
      <div
        key={i}
        className={`h-1.5 rounded-full transition-all duration-300 ${i === active ? "w-6 bg-[linear-gradient(90deg,#fff,#b8caf7)]" : "w-1.5 bg-white/25"}`}
      />
    ))}
  </div>
);

const TestimonialsCarousel = () => {
  const { t } = useLanguage();
  const [activeVideoId, setActiveVideoId] = useState<string | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [showHint, setShowHint] = useState(true);
  const [isDesktop, setIsDesktop] = useState(false);

  useEffect(() => {
    const mql = window.matchMedia("(min-width: 768px)");
    setIsDesktop(mql.matches);
    const handler = (e: MediaQueryListEvent) => setIsDesktop(e.matches);
    mql.addEventListener("change", handler);
    return () => mql.removeEventListener("change", handler);
  }, []);

  const [emblaRef, emblaApi] = useEmblaCarousel({
    align: "center",
    containScroll: false,
    loop: false,
    skipSnaps: false,
    dragFree: false,
    dragThreshold: 20,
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

  const handlePlay = (id: string) => {
    setActiveVideoId(id);
  };

  const handleClose = () => {
    setActiveVideoId(null);
  };

  return (
    <section
      className="ba-dark relative isolate touch-pan-y overflow-hidden rounded-[clamp(28px,4vw,56px)] py-[clamp(72px,9vw,128px)]"
      aria-labelledby="depoimentos-title"
    >
      <div aria-hidden="true" className="ba-glow left-[-180px] top-[-120px] h-[460px] w-[460px] animate-[ba-drift1_30s_ease-in-out_infinite_alternate] bg-[rgba(71,107,192,0.5)] sm:h-[620px] sm:w-[620px]" />
      <div aria-hidden="true" className="ba-glow bottom-[-160px] right-[-160px] h-[380px] w-[380px] animate-[ba-drift3_34s_ease-in-out_infinite_alternate] bg-[rgba(144,36,52,0.5)] sm:h-[560px] sm:w-[560px]" />
      <div aria-hidden="true" className="ba-lines" />

      <div className="ba-wrap relative z-[2]">
        <header className="mx-auto mb-12 max-w-[920px] text-center sm:mb-16">
          <Eyebrow tone="dark">{t("landing.testimonials.badge")}</Eyebrow>
          <h2 id="depoimentos-title" className="ba-h2 ba-rv mt-6 text-balance !text-[clamp(32px,4.8vw,62px)]" style={revealDelay(1)}>
            {t("landing.testimonials.title")} <span className="ba-serif ba-grad-text-dark text-[1.12em] leading-none">{t("landing.brandName")}</span>
          </h2>
          <p className="ba-lead ba-rv mx-auto mt-5 text-balance max-w-[640px] !text-[rgba(232,238,255,0.84)]" style={revealDelay(2)}>
            {t("landing.testimonials.subtitle")}
          </p>
        </header>

        {/* Um layout por vez: dois montados tocariam o áudio em dobro */}
        {isDesktop ? (
          <div className="mx-auto grid max-w-[1120px] grid-cols-3 gap-5 lg:gap-8 lg:pb-6">
            {videoTestimonials.map((testimonial, index) => (
              <div key={testimonial.id} className="ba-rv-scale" style={revealDelay(index + 1)}>
                <div className={`transition-transform duration-700 [transition-timing-function:var(--ba-ease)] ${DESKTOP_POSE[index]}`}>
                  <TestimonialCard
                    testimonial={testimonial}
                    isPlaying={activeVideoId === testimonial.id}
                    onPlay={() => handlePlay(testimonial.id)}
                    onClose={handleClose}
                  />
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="md:hidden">
            <div className="-mx-[var(--ba-gutter)] touch-pan-y overflow-hidden" ref={emblaRef}>
              <div className="flex touch-pan-y gap-4">
                {videoTestimonials.map((testimonial) => (
                  <div key={testimonial.id} className="min-w-0 flex-[0_0_280px] touch-pan-y sm:flex-[0_0_320px]">
                    <TestimonialCard
                      testimonial={testimonial}
                      isPlaying={activeVideoId === testimonial.id}
                      onPlay={() => handlePlay(testimonial.id)}
                      onClose={handleClose}
                    />
                  </div>
                ))}
              </div>
            </div>

            <CarouselDots count={videoTestimonials.length} active={selectedIndex} />

            <AnimatePresence>
              {showHint && (
                <motion.div
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -5 }}
                  className="mt-4 flex items-center justify-center gap-1.5 text-xs font-medium text-white/70"
                >
                  <span>{t("landing.testimonials.swipeHint")}</span>
                  <motion.div animate={{ x: [0, 6, 0] }} transition={{ repeat: Infinity, duration: 1.5, ease: "easeInOut" }}>
                    <ChevronRight className="h-3.5 w-3.5" />
                  </motion.div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        )}
      </div>
    </section>
  );
};

export default TestimonialsCarousel;
