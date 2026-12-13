import "./shell.css";
import type { ReactNode } from "react";
import {
  FLAME_RADIUS,
  FLAME_SQUARE,
  FLAME_VIEW_BOX,
  flameSquares,
} from "@warmbuild/content/flame-mark";

const SQUARES = flameSquares();

export function FlameMark() {
  return (
    <svg className="flame" viewBox={FLAME_VIEW_BOX} aria-hidden="true">
      {SQUARES.map(({ x, y, heats }) => (
        <rect
          key={`${x}-${y}`}
          x={x}
          y={y}
          width={FLAME_SQUARE}
          height={FLAME_SQUARE}
          rx={FLAME_RADIUS}
          className={`h${heats[0]}`}
        />
      ))}
    </svg>
  );
}

export function Logo({ href = "/" }: { readonly href?: string | undefined }) {
  return (
    <a className="logo" href={href} aria-label="Warmbuild home">
      <FlameMark />
      <span>Warmbuild</span>
    </a>
  );
}

export function AppShell({
  nav,
  actions,
  children,
}: {
  readonly nav?: ReactNode | undefined;
  readonly actions?: ReactNode | undefined;
  readonly children: ReactNode;
}) {
  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="shell-bar">
        <div className="shell-bar-in">
          <Logo />
          {nav && <span className="shell-sep" aria-hidden="true" />}
          {nav && <div className="shell-nav">{nav}</div>}
          <span className="spacer" />
          {actions}
        </div>
      </header>
      <main id="main" className="shell-main">
        {children}
      </main>
    </>
  );
}

export function PageHeader({
  title,
  badges,
  description,
  actions,
}: {
  readonly title: ReactNode;
  readonly badges?: ReactNode | undefined;
  readonly description?: ReactNode | undefined;
  readonly actions?: ReactNode | undefined;
}) {
  return (
    <div className="page-head">
      <div className="page-head-main">
        <div className="page-head-title">
          <h1>{title}</h1>
          {badges && <div className="page-head-badges">{badges}</div>}
        </div>
        {description && <p className="page-head-desc">{description}</p>}
      </div>
      {actions && <div className="page-head-actions">{actions}</div>}
    </div>
  );
}

export const HideOnMobile = ({ children }: { readonly children: ReactNode }) => (
  <span className="hide-sm">{children}</span>
);
