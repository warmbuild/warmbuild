import "./Text.css";
import type { ElementType, ReactNode } from "react";

export interface TextProps {
  readonly as?: ElementType | undefined;
  readonly size?: "xs" | "sm" | "md" | "lg" | "xl" | "2xl" | undefined;
  readonly weight?: "regular" | "medium" | "semibold" | undefined;
  readonly tone?: "default" | "muted" | "subtle" | "error" | "success" | undefined;
  readonly mono?: boolean | undefined;
  /** One line, ellipsis; pair with a title or Tooltip for the full text. */
  readonly truncate?: boolean | undefined;
  /** Tabular figures, never wrapped. */
  readonly num?: boolean | undefined;
  readonly title?: string | undefined;
  readonly id?: string | undefined;
  readonly children?: ReactNode | undefined;
}

export function Text({
  as: As = "p",
  size = "md",
  weight,
  tone,
  mono,
  truncate,
  num,
  ...rest
}: TextProps) {
  return (
    <As
      className="text"
      data-size={size}
      data-weight={weight}
      data-tone={tone}
      data-mono={mono ? "" : undefined}
      data-truncate={truncate ? "" : undefined}
      data-num={num ? "" : undefined}
      {...rest}
    />
  );
}
