"use client";

import Image, { type StaticImageData } from "next/image";
import { MapPin, ChevronLeft, ChevronRight, GraduationCap, School } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useState, useEffect, useCallback, useRef } from "react";
import { createPortal } from "react-dom";
import useEmblaCarousel from "embla-carousel-react";
import { useLanguage } from "@/i18n";
import leandroHarvard from "@/assets/leandro-harvard.jpg";
import thumbTaft from "@/assets/thumb-Taft.jpg";
import thumbBenfica from "@/assets/thumb-benfica.jpg";
import thumbImgAcademy from "@/assets/thumb-imgAcademy.jpg";
import thumbRps from "@/assets/thumb-rps.jpg";
import thumbMiami from "@/assets/thumb-miami.jpg";
import thumbFlorida from "@/assets/thumb-florida.jpg";
import thumbFiu from "@/assets/thumb-fiu.jpg";
import Eyebrow from "./brand/Eyebrow";
import { revealDelay } from "./brand/revealDelay";
import { CloseVideoButton, PlayBadge, PosterProgress, RecBadge } from "./brand/VideoPosterUi";

interface Institution {
  id: string;
  name: string;
  location: string;
  type: "university" | "prep-school";
  photo: StaticImageData;
  /** Compensa o crop 16:9 nas fotos verticais (mantém rostos no quadro) */
  imagePosition?: string;
  youtubeId: string;
}

const schools: Institution[] = [
  {
    id: "taft",
    name: "The Taft School",
    location: "Watertown, CT",
    type: "prep-school",
    photo: thumbTaft,
    imagePosition: "50% 35%",
    youtubeId: "ZPXd4GKYvQ8",
  },
  {
    id: "benfica",
    name: "Benfica Residential Academy",
    location: "Saint Leo, FL",
    type: "prep-school",
    photo: thumbBenfica,
    youtubeId: "Byr7E1W8JSk",
  },
  {
    id: "img-academy",
    name: "IMG Academy",
    location: "Bradenton, FL",
    type: "prep-school",
    photo: thumbImgAcademy,
    youtubeId: "zlJ3WUHY_BI",
  },
  {
    id: "rps",
    name: "RPS Academies",
    location: "Port St. Lucie, FL",
    type: "prep-school",
    photo: thumbRps,
    youtubeId: "VLnk65O91Pg",
  },
];

const universities: Institution[] = [
  {
    id: "harvard",
    name: "Harvard University",
    location: "Cambridge, MA",
    type: "university",
    photo: leandroHarvard,
    imagePosition: "50% 30%",
    youtubeId: "qlSNBAQQPUs", // Placeholder video
  },
  {
    id: "miami",
    name: "University of Miami",
    location: "Coral Gables, FL",
    type: "university",
    photo: thumbMiami,
    youtubeId: "gvcUVL0j_eQ",
  },
  {
    id: "florida",
    name: "University of Florida",
    location: "Gainesville, FL",
    type: "university",
    photo: thumbFlorida,
    youtubeId: "gpT0gG8nK6U",
  },
  {
    id: "fiu",
    name: "Florida International University",
    location: "Miami, FL",
    type: "university",
    photo: thumbFiu,
    youtubeId: "t2-hpjOVjNQ",
  },
];

const allInstitutions = [...schools, ...universities];

interface InstitutionCardProps {
  institution: Institution;
  onPlay: (id: string) => void;
}

const InstitutionCard = ({ institution, onPlay }: InstitutionCardProps) => {
  const { t } = useLanguage();
  const isUniversity = institution.type === "university";

  // Nome fora da imagem: várias capas já trazem texto impresso no rodapé
  return (
    <button
      type="button"
      onClick={() => onPlay(institution.id)}
      aria-label={`${institution.name}, ${institution.location}`}
      className="ba-glass-dark group flex h-full w-full cursor-pointer flex-col rounded-[26px] p-2 text-left text-white transition-[background-color] duration-500 hover:bg-white/[0.12] focus-visible:outline-3 focus-visible:-outline-offset-3 focus-visible:outline-white sm:rounded-[32px] sm:p-2.5"
    >
      <span className="relative block aspect-video w-full overflow-hidden rounded-[19px] bg-[var(--ba-navy-2)] sm:rounded-[23px]">
        <Image
          src={institution.photo}
          alt={`${t("landing.institutionalRecognition.photoAltPrefix")} ${institution.name}`}
          fill
          sizes="(max-width: 639px) 85vw, (max-width: 1023px) 55vw, 560px"
          className="object-cover transition-transform duration-700 [transition-timing-function:var(--ba-ease)] group-hover:scale-[1.04]"
          style={{ objectPosition: institution.imagePosition ?? "center" }}
        />
        <span aria-hidden="true" className="absolute inset-0 bg-[linear-gradient(180deg,rgba(10,26,69,0.35)_0%,rgba(10,26,69,0)_32%,rgba(10,26,69,0)_78%,rgba(10,26,69,0.5)_100%)]" />

        <span className="absolute inset-x-3 top-3 flex items-center justify-between gap-2 sm:inset-x-4 sm:top-4">
          <span
            className={`rounded-full px-3 py-1.5 text-[10px] font-semibold tracking-[0.1em] shadow-[inset_0_1px_0_rgba(255,255,255,0.3)] sm:text-[11px] ${
              isUniversity ? "bg-[linear-gradient(135deg,var(--ba-wine-2),var(--ba-wine))]" : "bg-[linear-gradient(135deg,#3d61c8,var(--ba-blue))]"
            }`}
          >
            {isUniversity ? t("landing.institutionalRecognition.typeUniversity") : t("landing.institutionalRecognition.typePrepSchool")}
          </span>
          <span aria-hidden="true">
            <RecBadge />
          </span>
        </span>
        <span aria-hidden="true" className="absolute inset-x-4 bottom-3.5 block sm:inset-x-5 sm:bottom-4">
          <PosterProgress start="65%" />
        </span>
      </span>

      <span className="flex w-full items-center justify-between gap-3 px-2.5 pb-2 pt-3.5 sm:px-3.5 sm:pb-2.5 sm:pt-4">
        <span className="min-w-0 flex-1">
          <span className="block truncate font-[family-name:var(--ba-display)] text-[17px] font-semibold leading-tight tracking-[-0.03em] sm:text-[22px]">
            {institution.name}
          </span>
          <span className="mt-1 flex items-center gap-1.5 text-[12.5px] font-medium text-white/80 sm:text-sm">
            <MapPin className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
            {institution.location}
          </span>
        </span>
        <PlayBadge />
      </span>
    </button>
  );
};

const ARROW_CLASS =
  "ba-glass-dark grid h-11 w-11 place-items-center rounded-full text-white transition-[background-color,opacity] duration-300 hover:bg-white/[0.18] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:opacity-35 disabled:hover:bg-white/[0.07]";

interface InstitutionCarouselProps {
  title: string;
  icon: LucideIcon;
  institutions: Institution[];
  onPlay: (id: string) => void;
}

const InstitutionCarousel = ({ title, icon: Icon, institutions, onPlay }: InstitutionCarouselProps) => {
  const { t } = useLanguage();
  // Slides a 45% no desktop: 2 cards inteiros + pedaço do próximo visível —
  // o corte é o affordance de que a fileira é um carrossel.
  const [emblaRef, emblaApi] = useEmblaCarousel({
    align: "start",
    containScroll: "trimSnaps",
    dragThreshold: 20,
  });
  const [canPrev, setCanPrev] = useState(false);
  const [canNext, setCanNext] = useState(true);

  const onSelect = useCallback(() => {
    if (!emblaApi) return;
    setCanPrev(emblaApi.canScrollPrev());
    setCanNext(emblaApi.canScrollNext());
  }, [emblaApi]);

  useEffect(() => {
    if (!emblaApi) return;
    onSelect();
    emblaApi.on("select", onSelect);
    emblaApi.on("reInit", onSelect);
    return () => {
      emblaApi.off("select", onSelect);
      emblaApi.off("reInit", onSelect);
    };
  }, [emblaApi, onSelect]);

  return (
    <div className="ba-rv" style={revealDelay(1)}>
      <div className="mb-5 flex items-center gap-3 sm:mb-6 sm:gap-5">
        <h3 className="ba-h3 m-0 flex items-center gap-3 text-[20px] sm:text-[26px]">
          <span className="grid h-10 w-10 flex-none place-items-center rounded-[13px] bg-white/[0.12] shadow-[inset_0_1px_0_rgba(255,255,255,0.35),inset_0_0_0_1px_rgba(255,255,255,0.14)] sm:h-11 sm:w-11">
            <Icon className="h-5 w-5 text-[#dbe5ff]" aria-hidden="true" />
          </span>
          {title}
        </h3>
        <div aria-hidden="true" className="h-px flex-1 bg-[linear-gradient(90deg,rgba(255,255,255,0.2),rgba(255,255,255,0.04))]" />
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => emblaApi?.scrollPrev()}
            disabled={!canPrev}
            aria-label={t("landing.institutionalRecognition.carouselPrev")}
            className={ARROW_CLASS}
          >
            <ChevronLeft className="h-5 w-5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => emblaApi?.scrollNext()}
            disabled={!canNext}
            aria-label={t("landing.institutionalRecognition.carouselNext")}
            className={ARROW_CLASS}
          >
            <ChevronRight className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* 2 cartões inteiros + pedaço do próximo no desktop */}
      <div className="-my-2 touch-pan-y overflow-hidden rounded-[26px] py-2 sm:rounded-[32px]" ref={emblaRef}>
        <div className="flex touch-pan-y">
          {institutions.map((institution) => (
            <div key={institution.id} className="min-w-0 flex-[0_0_88%] pr-3.5 sm:flex-[0_0_57%] sm:pr-5 md:flex-[0_0_46%]">
              <InstitutionCard institution={institution} onPlay={onPlay} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

const InstitutionalRecognitionSection = () => {
  const { t } = useLanguage();
  const [activeVideo, setActiveVideo] = useState<string | null>(null);
  const activeInstitution = allInstitutions.find((institution) => institution.id === activeVideo);
  const triggerRef = useRef<HTMLElement | null>(null);
  const closeVideo = useCallback(() => setActiveVideo(null), []);
  const openVideo = useCallback((id: string) => {
    triggerRef.current = document.activeElement as HTMLElement | null;
    setActiveVideo(id);
  }, []);

  useEffect(() => {
    if (!activeVideo) return;
    // O foco entra no botão de fechar (autoFocus) e volta para o cartão que abriu o vídeo
    const trigger = triggerRef.current;
    const closeOnEscape = (event: KeyboardEvent) => event.key === "Escape" && closeVideo();
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("keydown", closeOnEscape);
      trigger?.focus({ preventScroll: true });
    };
  }, [activeVideo, closeVideo]);

  return (
    <section
      className="ba-dark relative isolate overflow-hidden rounded-[clamp(28px,4vw,56px)] py-[clamp(72px,9vw,128px)]"
      aria-labelledby="reconhecimento-title"
    >
      <div aria-hidden="true" className="ba-glow right-[-180px] top-[-140px] h-[460px] w-[460px] animate-[ba-drift3_30s_ease-in-out_infinite_alternate] bg-[rgba(71,107,192,0.5)] sm:h-[640px] sm:w-[640px]" />
      <div aria-hidden="true" className="ba-glow bottom-[-180px] left-[-160px] h-[380px] w-[380px] animate-[ba-drift1_34s_ease-in-out_infinite_alternate] bg-[rgba(144,36,52,0.45)] sm:h-[560px] sm:w-[560px]" />
      <div aria-hidden="true" className="ba-lines" />

      <div className="ba-wrap relative z-[2]">
        <header className="mx-auto mb-12 max-w-[900px] text-center sm:mb-16">
          <Eyebrow tone="dark">{t("landing.institutionalRecognition.badge")}</Eyebrow>
          <h2 id="reconhecimento-title" className="ba-h2 ba-rv mt-6 text-balance" style={revealDelay(1)}>
            {t("landing.institutionalRecognition.title1")}{" "}
            <span className="ba-serif ba-grad-text-dark text-[1.12em] leading-none">{t("landing.institutionalRecognition.title2")}</span>
          </h2>
          <p className="ba-lead ba-rv mx-auto mt-5 text-balance max-w-[640px] !text-[rgba(232,238,255,0.84)]" style={revealDelay(2)}>
            {t("landing.institutionalRecognition.subtitle")}
          </p>
        </header>

        <div className="space-y-12 sm:space-y-16">
          <InstitutionCarousel
            title={t("landing.institutionalRecognition.schoolsTitle")}
            icon={School}
            institutions={schools}
            onPlay={openVideo}
          />
          <InstitutionCarousel
            title={t("landing.institutionalRecognition.universitiesTitle")}
            icon={GraduationCap}
            institutions={universities}
            onPlay={openVideo}
          />
        </div>

        <p className="ba-rv mx-auto mb-0 mt-12 max-w-[640px] text-center text-[15px] font-medium text-[rgba(232,238,255,0.78)] sm:mt-14">
          {t("landing.institutionalRecognition.bottomNote")}
        </p>
      </div>

      {/* No body: a seção isola o empilhamento e a pílula do header ficaria por cima do vídeo */}
      {activeInstitution &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={activeInstitution.name}
            className="fixed inset-0 z-[120] flex items-center justify-center bg-[rgba(6,13,36,0.88)] p-4 backdrop-blur-md"
            onClick={closeVideo}
          >
            <div
              className="relative aspect-video w-full max-w-[1000px] overflow-hidden rounded-[22px] bg-black shadow-[0_40px_90px_-30px_rgba(0,0,0,0.8)]"
              onClick={(event) => event.stopPropagation()}
            >
              <iframe
                src={`https://www.youtube.com/embed/${activeInstitution.youtubeId}?autoplay=1&rel=0`}
                title={activeInstitution.name}
                className="absolute inset-0 h-full w-full border-0"
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                allowFullScreen
              />
              <CloseVideoButton label={t("landing.closeVideo")} onClose={closeVideo} autoFocus />
            </div>
          </div>,
          document.body,
        )}
    </section>
  );
};

export default InstitutionalRecognitionSection;
