"use client";

import Image from "next/image";
import { ChevronRight } from "lucide-react";
import useEmblaCarousel from "embla-carousel-react";
import AutoScroll from "embla-carousel-auto-scroll";
import { useLanguage } from "@/i18n";
import Eyebrow from "./brand/Eyebrow";
import { revealDelay } from "./brand/revealDelay";

// Local logo imports
import logoDme from "@/assets/academys/logoDME.png";
import logoHoosac from "@/assets/academys/logoHoosac.svg";
import logoImgAcademy from "@/assets/academys/logoIMGAcademy.svg";
import logoKiski from "@/assets/academys/logoKiski.png";
import logoWesttown from "@/assets/academys/logoWesttown.webp";
import logoHotchkiss from "@/assets/academys/logoHotchkiss.png";
import logoAndover from "@/assets/academys/logoAndover.png";
import logoSanDomenico from "@/assets/academys/logoSanDomenico.png";
import logoBenficaRa from "@/assets/academys/logoBenfica.png";
import logoStanford from "@/assets/academys/logoStanford.png";
import logoDuke from "@/assets/academys/logoDuke.png";
import logoUcla from "@/assets/academys/logoUcla.png";
import logoHarvard from "@/assets/academys/logoHavard.png";
import logoYale from "@/assets/academys/logoYale.png";
import logoPrinceton from "@/assets/academys/logoPrinceton.png";
import logoMichigan from "@/assets/academys/logoMichigan.png";
import logoColumbia from "@/assets/academys/logoColumbia.png";
import logoJhu from "@/assets/academys/logoHopkins.png";
import logoUchicago from "@/assets/academys/logoChicago.webp";
import logoNyu from "@/assets/academys/logoNyu.png";
import logoLoomis from "@/assets/academys/logoLoomis.png";
import logoMiami from "@/assets/academys/logoMiami.png";
import logoSanDiego from "@/assets/academys/logoSanDiego.png";
import logoThomasMore from "@/assets/academys/logoThomasMore.png";
import logoUsc from "@/assets/academys/logoUsc.svg";
import logoVermontAcademy from "@/assets/academys/logoVermontAcademy.png";
import logoTaft from "@/assets/academys/logoTaft.png";
import logoSpire from "@/assets/academys/logoSpire.png";
import logoMontverde from "@/assets/academys/logoMontverde.png";
import logoHyde from "@/assets/academys/logoHyde.jpg";
import logoWebb from "@/assets/academys/logoWebb.png";
import logoUMass from "@/assets/academys/logoUMass.png";
import logoCombineGoats from "@/assets/academys/logoCombineGoats.png";
import logoDarrowSchool from "@/assets/academys/logoDarrowSchool.png";
import logoBaylor from "@/assets/academys/logoBaylor.png";

const universities = [
  { name: "Taft", logo: logoTaft },
  { name: "Spire", logo: logoSpire },
  { name: "Montverde", logo: logoMontverde },
  { name: "IMG Academy", logo: logoImgAcademy },
  { name: "Stanford", logo: logoStanford },
  { name: "Duke", logo: logoDuke },
  { name: "UCLA", logo: logoUcla },
  { name: "Harvard", logo: logoHarvard },
  { name: "Yale", logo: logoYale },
  { name: "Princeton", logo: logoPrinceton },
  { name: "Michigan", logo: logoMichigan },
  { name: "Columbia", logo: logoColumbia },
  { name: "Johns Hopkins", logo: logoJhu },
  { name: "UChicago", logo: logoUchicago },
  { name: "DME Academy", logo: logoDme },
  { name: "Hoosac School", logo: logoHoosac },
  { name: "Kiski School", logo: logoKiski },
  { name: "San Domenico", logo: logoSanDomenico },
  { name: "Westtown", logo: logoWesttown },
  { name: "Hotchkiss", logo: logoHotchkiss },
  { name: "Andover", logo: logoAndover },
  { name: "Benfica", logo: logoBenficaRa },
  { name: "NYU", logo: logoNyu },
  { name: "Loomis Chaffee", logo: logoLoomis },
  { name: "University of Miami", logo: logoMiami },
  { name: "UC San Diego", logo: logoSanDiego },
  { name: "St. Thomas More", logo: logoThomasMore },
  { name: "USC", logo: logoUsc },
  { name: "Vermont Academy", logo: logoVermontAcademy },
  { name: "Hyde School", logo: logoHyde },
  { name: "Webb School", logo: logoWebb },
  { name: "UMass", logo: logoUMass },
  { name: "Combine Goats", logo: logoCombineGoats },
  { name: "Darrow School", logo: logoDarrowSchool },
  { name: "Baylor School", logo: logoBaylor },
];

const UniversityCarousel = () => {
  const { t } = useLanguage();
  const [emblaRef] = useEmblaCarousel(
    {
      loop: true,
      align: "start",
      dragFree: true,
    },
    [
      AutoScroll({
        speed: 1,
        stopOnInteraction: false,
        stopOnMouseEnter: true,
      })
    ]
  );

  return (
    <section className="relative isolate pb-[clamp(46px,5.5vw,78px)] pt-[clamp(30px,3.7vw,54px)]" aria-labelledby="instituicoes-title">
      <div className="ba-wrap relative z-[2] mb-7 text-center sm:mb-8.5">
        <Eyebrow>{t("landing.universityCarousel.badge")}</Eyebrow>
        <h2
          id="instituicoes-title"
          className="ba-h2 ba-rv mx-auto mt-[17px] max-w-[770px] text-balance !text-[clamp(26px,3.35vw,45px)] text-[var(--ba-navy)]"
          style={revealDelay(1)}
        >
          {t("landing.universityCarousel.title1")}{" "}
          <span className="ba-serif ba-grad-text text-[1.12em] leading-none">{t("landing.universityCarousel.title2")}</span>
        </h2>
      </div>

      <p className="relative z-[2] mb-3 flex items-center justify-center gap-1 text-xs font-medium text-[var(--ba-ink-3)] sm:hidden">
        <span>{t("landing.universityCarousel.swipeHint")}</span>
        <ChevronRight className="h-3 w-3" aria-hidden="true" />
      </p>

      <div className="ba-wrap relative z-[2]">
        <div className="ba-glass ba-rv overflow-hidden rounded-[20px] !bg-white/[0.82] py-3.5 sm:rounded-[26px] sm:py-5" style={revealDelay(2)}>
          <div
            className="ba-marquee cursor-grab active:cursor-grabbing"
            ref={emblaRef}
          >
            <div className="flex">
              {/* Lista triplicada: o loop do embla emenda sem salto em telas largas */}
              {[...universities, ...universities, ...universities].map((uni, index) => (
                <div
                  key={`${uni.name}-${index}`}
                  aria-hidden={index >= universities.length || undefined}
                  className="group mx-[15px] flex h-14 w-22 flex-none items-center justify-center sm:mx-6.5 sm:h-17 sm:w-[124px]"
                >
                  {/* multiply apaga o fundo branco dos logos opacos contra o vidro */}
                  <Image
                    src={uni.logo}
                    alt={uni.name}
                    sizes="124px"
                    className="h-auto max-h-full w-auto max-w-full object-contain opacity-70 mix-blend-multiply grayscale transition-[filter,opacity] duration-500 group-hover:opacity-100 group-hover:grayscale-0"
                  />
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};

export default UniversityCarousel;
