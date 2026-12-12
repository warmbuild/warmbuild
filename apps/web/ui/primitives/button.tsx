import "./button.css";
import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode } from "react";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "danger-solid";
export type ButtonSize = "sm" | "md" | "lg";

interface Common {
  readonly variant?: ButtonVariant | undefined;
  readonly size?: ButtonSize | undefined;
  /** An icon-only button: square, and `aria-label` becomes required in practice. */
  readonly icon?: boolean | undefined;
  /** A fixed minimum width, so buttons whose label changes from row to row line up. */
  readonly wide?: boolean | undefined;
  readonly children?: ReactNode | undefined;
}

export type ButtonProps = Common & ButtonHTMLAttributes<HTMLButtonElement>;
export type LinkButtonProps = Common &
  AnchorHTMLAttributes<HTMLAnchorElement> & { readonly href: string };

const attrs = ({ variant = "secondary", size = "md", icon, wide }: Common) => ({
  className: "btn",
  "data-variant": variant,
  "data-size": size,
  "data-icon": icon ? "" : undefined,
  "data-wide": wide ? "" : undefined,
});

export function Button({ variant, size, icon, wide, type = "button", ...rest }: ButtonProps) {
  return <button type={type} {...attrs({ variant, size, icon, wide })} {...rest} />;
}

export function LinkButton({ variant, size, icon, wide, ...rest }: LinkButtonProps) {
  return <a {...attrs({ variant, size, icon, wide })} {...rest} />;
}
