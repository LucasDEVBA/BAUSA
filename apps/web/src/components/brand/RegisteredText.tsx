import { Fragment } from "react";

interface RegisteredTextProps {
  text: string;
}

/** No itálico serifado o ® vira um círculo enorme: aqui ele é um sobrescrito discreto. */
export default function RegisteredText({ text }: RegisteredTextProps) {
  return text.split("®").map((part, index) => (
    <Fragment key={index}>
      {index > 0 && (
        <sup className="ml-[0.08em] align-[1.55em] font-[family-name:var(--ba-display)] text-[0.3em] font-semibold not-italic leading-none">®</sup>
      )}
      {part}
    </Fragment>
  ));
}
