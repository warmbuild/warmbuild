import "./Shell.css";
import type { ReactNode } from "react";

/** The Warmbuild mark: a flame in one colour. */
export function FlameMark() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path fill="currentColor" d="M12.3 2c1.3 3.2 5.7 5.2 5.7 9.9A6 6 0 0 1 6 12c0-2.4 1.2-4 2.6-5.1.2 1.7.9 2.8 2.1 3.3-.4-3.2.4-5.9 1.6-8.2Z" />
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

/** Header (logo, `nav` after a slash, `actions` on the right) and the page column. */
export function AppShell({ nav, actions, children }: { readonly nav?: ReactNode | undefined; readonly actions?: ReactNode | undefined; readonly children: ReactNode }) {
  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <header className="shell-bar">
        <div className="shell-bar-in">
          <Logo />
          {nav && <span className="shell-sep" aria-hidden="true" />}
          {nav && <div className="shell-nav">{nav}</div>}
          <span className="spacer" />
          {actions}
        </div>
      </header>
      <main id="main" className="shell-main">{children}</main>
    </>
  );
}

export function PageHeader({ title, badges, description, actions }: {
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

/** Hidden below 640px wide. */
export const HideOnMobile = ({ children }: { readonly children: ReactNode }) => <span className="hide-sm">{children}</span>;
