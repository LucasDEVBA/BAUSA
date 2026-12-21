"use client";

import Image from "next/image";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useState, useRef, useEffect, useCallback } from "react";
import { useLanguage } from "@/i18n";
import paiBento from "@/assets/PAI-BENTO.jpeg";
import maeIsadora from "@/assets/MAE-ISADORA.jpeg";
import priscilaMoraes from "@/assets/PRISCILA-MORAES.jpeg";
import GabrielMachado from "@/assets/GABRIEL-MACHADO.jpeg";
import comperlingo from "@/assets/Comperlingo.jpeg";
import paiLizValverde from "@/assets/paiLizValverde.jpg";
import Eyebrow from "./brand/Eyebrow";
import MeshBackground from "./brand/MeshBackground";
import { revealDelay } from "./brand/revealDelay";
import { CloseVideoButton, PlayBadge, PosterProgress, RecBadge } from "./brand/VideoPosterUi";

const parentTestimonials = [
  {
    familyName: "Família Valverde",
    thumbnail: paiLizValverde,
    youtubeId: "wJUf_efdc8s",
  },
  {
    familyName: "Família Mello",
    thumbnail: paiBento,
    youtubeId: "1WDFoyA5p8U",
  },
  {
    familyName: "Família Santiago",
    thumbnail: maeIsadora,
    youtubeId: "enS5ZAGRJ0g",
  },
  {
    familyName: "Família Moraes",
    thumbnail: priscilaMoraes,
    youtubeId: "KFkoxh4nTHU",
  },
  {
    familyName: "Família Machado",
    thumbnail: GabrielMachado,
    youtubeId: "8RtvPgeZ8yI",
  },
  {
    familyName: "Família Comperlingo",
    thumbnail: comperlingo,
    youtubeId: "lXzJkGgZkTw",
  },
];

interface ParentVideoCardProps {
  testimonial: typeof parentTestimonials[0];
  isPlaying: boolean;
  onPlay: () => void;
  onClose: () => void;
}

const ParentVideoCard = ({ testimonial, isPlaying, onPlay, onClose }: ParentVideoCardProps) => {
  const { t } = useLanguage();
  const videoLabel = `${t("landing.testimonials.videoTitle")} ${testimonial.familyName}`;

  return (
    <article className="ba-glass w-[198px] rounded-[24px] p-1.5 transition-transform duration-700 [transition-timing-function:var(--ba-ease)] hover:-translate-y-1.5 sm:w-[272px] sm:rounded-[28px]">
      <div className="relative aspect-[9/16] overflow-hidden rounded-[18px] bg-[var(--ba-navy-2)] sm:rounded-[20px]">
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
              sizes="272px"
              className="object-cover transition-transform duration-700 [transition-timing-function:var(--ba-ease)] group-hover:scale-[1.04]"
            />
            <span aria-hidden="true" className="absolute inset-0 bg-[linear-gradient(180deg,rgba(10,26,69,0)_55%,rgba(10,26,69,0.9)_100%)]" />
            <span className="absolute inset-x-[13px] bottom-3.5 block text-white sm:inset-x-[17px] sm:bottom-[17px]">
              <span aria-hidden="true" className="mb-2 block">
                <RecBadge />
              </span>
              <span className="mb-[11px] flex items-end justify-between gap-2">
                <span className="font-[family-name:var(--ba-display)] text-[15px] font-semibold leading-tight tracking-[-0.022em] sm:text-[18.5px]">
                  {testimonial.familyName}
                </span>
                <PlayBadge className="!h-10 !w-10" />
              </span>
              <span aria-hidden="true">
                <PosterProgress start="30%" />
              </span>
            </span>
          </button>
        )}
      </div>
    </article>
  );
};

const MOBILE_BREAKPOINT_PX = 640;
// Largura do cartão + gap da faixa, nos dois tamanhos definidos nas classes
const getCardStep = () => (window.innerWidth < MOBILE_BREAKPOINT_PX ? 198 + 12 : 272 + 20);

const ARROW_CLASS =
  "ba-glass absolute top-1/2 z-20 hidden h-11.5 w-11.5 -translate-y-1/2 place-items-center rounded-full !bg-white/[0.88] text-[var(--ba-navy)] transition-opacity duration-300 hover:!bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ba-blue-2)] disabled:pointer-events-none disabled:opacity-0 sm:grid";

const ParentTestimonialsSection = () => {
  const { t } = useLanguage();
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(true);
  const [activeVideoIndex, setActiveVideoIndex] = useState<number | null>(null);
  const [activeCardIndex, setActiveCardIndex] = useState(0);

  const rafRef = useRef<number>(0);

  const checkScrollability = useCallback(() => {
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      if (scrollContainerRef.current) {
        const { scrollLeft, scrollWidth, clientWidth } = scrollContainerRef.current;
        setCanScrollLeft(scrollLeft > 0);
        setCanScrollRight(scrollLeft < scrollWidth - clientWidth - 10);
        // Calcula índice do card ativo com base na posição do scroll
        const computed = Math.round(scrollLeft / getCardStep());
        setActiveCardIndex(Math.min(Math.max(computed, 0), parentTestimonials.length - 1));
      }
      rafRef.current = 0;
    });
  }, []);

  useEffect(() => {
    checkScrollability();
    window.addEventListener('resize', checkScrollability);
    return () => {
      window.removeEventListener('resize', checkScrollability);
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [checkScrollability]);

  const scroll = (direction: 'left' | 'right') => {
    if (scrollContainerRef.current) {
      const scrollAmount = direction === 'left' ? -getCardStep() : getCardStep();
      scrollContainerRef.current.scrollBy({
        left: scrollAmount,
        behavior: 'smooth'
      });
    }
  };

  return (
    <section className="relative isolate ba-section" aria-labelledby="familias-title">
      <MeshBackground
        blobs={["b2", "b3", "b4"]}
        className="[mask-image:linear-gradient(180deg,transparent,#000_14%,#000_86%,transparent)] [&_.ba-b2]:!opacity-45 [&_.ba-b3]:!left-[-6vw] [&_.ba-b3]:!top-[50%] [&_.ba-b3]:!opacity-30"
      />

      <header className="ba-wrap relative z-[2] mb-7 text-center sm:mb-10">
        <Eyebrow>{t("landing.parentTestimonials.badge")}</Eyebrow>
        <h2 id="familias-title" className="ba-h2 ba-rv mx-auto mt-5 max-w-[780px] text-balance text-[var(--ba-navy)]" style={revealDelay(1)}>
          {t("landing.parentTestimonials.title1")}{" "}
          <span className="ba-serif ba-grad-text text-[1.14em] leading-none">{t("landing.parentTestimonials.title2")}</span>.
        </h2>
        <p className="ba-lead ba-rv mx-auto mt-[17px] text-balance max-w-[560px]" style={revealDelay(2)}>
          {t("landing.parentTestimonials.subtitle")}
        </p>
      </header>

      <p className="relative z-[2] mb-3 flex items-center justify-center gap-1 text-xs font-medium text-[var(--ba-ink-3)] sm:hidden">
        <span>{t("landing.parentTestimonials.swipeHint")}</span>
        <ChevronRight className="h-3 w-3" aria-hidden="true" />
      </p>

      <div className="ba-rv relative z-[2]" style={revealDelay(2)}>
        <button
          type="button"
          onClick={() => scroll('left')}
          disabled={!canScrollLeft}
          aria-label={t("landing.institutionalRecognition.carouselPrev")}
          className={`${ARROW_CLASS} left-4 lg:left-8`}
          style={{ position: "absolute" }}
        >
          <ChevronLeft className="h-5 w-5" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() => scroll('right')}
          disabled={!canScrollRight}
          aria-label={t("landing.institutionalRecognition.carouselNext")}
          className={`${ARROW_CLASS} right-4 lg:right-8`}
          style={{ position: "absolute" }}
        >
          <ChevronRight className="h-5 w-5" aria-hidden="true" />
        </button>

        <div
          ref={scrollContainerRef}
          onScroll={checkScrollability}
          className="scrollbar-hide flex snap-x snap-mandatory gap-3 overflow-x-auto scroll-smooth px-[var(--ba-gutter)] pb-13 pt-2.5 [justify-content:safe_center] sm:gap-5"
          style={{ WebkitOverflowScrolling: "touch" }}
        >
          {parentTestimonials.map((testimonial, index) => (
            <div key={testimonial.familyName} className="flex-none snap-center">
              <ParentVideoCard
                testimonial={testimonial}
                isPlaying={activeVideoIndex === index}
                onPlay={() => setActiveVideoIndex(index)}
                onClose={() => setActiveVideoIndex(null)}
              />
            </div>
          ))}
        </div>
      </div>

      <div className={`relative z-[2] -mt-6 flex justify-center gap-2 ${canScrollLeft || canScrollRight ? "" : "invisible"}`}>
        {parentTestimonials.map((testimonial, index) => (
          <div
            key={testimonial.familyName}
            className={`h-1.5 rounded-full transition-all duration-300 ${
              index === activeCardIndex ? "w-6 bg-[linear-gradient(90deg,var(--ba-blue),var(--ba-wine))]" : "w-1.5 bg-[rgba(31,63,163,0.22)]"
            }`}
          />
        ))}
      </div>
    </section>
  );
};

export default ParentTestimonialsSection;
