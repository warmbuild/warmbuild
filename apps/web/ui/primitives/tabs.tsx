import "./tabs.css";
import { useRef, type KeyboardEvent, type ReactNode } from "react";

export interface TabItem {
  readonly id: string;
  readonly label: ReactNode;
  readonly count?: number | undefined;
}

const Count = ({ n }: { readonly n?: number | undefined }) =>
  n === undefined ? null : <span className="tab-count">{n}</span>;

/** Tabs that switch a panel in place (ARIA tabs, arrow keys move between them). */
export function Tabs({
  label,
  items,
  value,
  onChange,
  idBase,
  size,
  inset,
}: {
  readonly label: string;
  readonly items: ReadonlyArray<TabItem>;
  readonly value: string;
  readonly onChange: (id: string) => void;
  /** Prefix for tab and panel ids; `TabPanel` takes the same one. */
  readonly idBase: string;
  readonly size?: "sm" | "md" | undefined;
  /** Pad the row to line up with a card's content. */
  readonly inset?: boolean | undefined;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const onKey = (e: KeyboardEvent) => {
    const i = items.findIndex((t) => t.id === value);
    const next =
      e.key === "ArrowRight"
        ? i + 1
        : e.key === "ArrowLeft"
          ? i - 1
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? items.length - 1
              : -2;
    if (next === -2) return;
    e.preventDefault();
    const t = items[(next + items.length) % items.length]!;
    onChange(t.id);
    ref.current
      ?.querySelector<HTMLButtonElement>(`#${CSS.escape(`${idBase}-tab-${t.id}`)}`)
      ?.focus();
  };
  return (
    <div
      ref={ref}
      className="tabs"
      role="tablist"
      aria-label={label}
      data-size={size}
      data-inset={inset ? "" : undefined}
      onKeyDown={onKey}
    >
      {items.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          className="tab"
          id={`${idBase}-tab-${t.id}`}
          aria-selected={t.id === value}
          aria-controls={`${idBase}-panel-${t.id}`}
          tabIndex={t.id === value ? 0 : -1}
          onClick={() => onChange(t.id)}
        >
          {t.label}
          <Count n={t.count} />
        </button>
      ))}
    </div>
  );
}

export function TabPanel({
  idBase,
  id,
  children,
}: {
  readonly idBase: string;
  readonly id: string;
  readonly children: ReactNode;
}) {
  return (
    <div role="tabpanel" id={`${idBase}-panel-${id}`} aria-labelledby={`${idBase}-tab-${id}`}>
      {children}
    </div>
  );
}

/** Tabs that are links (page sections with their own URL). */
export function TabLinks({
  label,
  items,
  current,
}: {
  readonly label: string;
  readonly items: ReadonlyArray<TabItem & { readonly href: string }>;
  readonly current: string;
}) {
  return (
    <nav className="tabs" aria-label={label}>
      {items.map((t) => (
        <a
          key={t.id}
          className="tab"
          href={t.href}
          aria-current={t.id === current ? "page" : undefined}
        >
          {t.label}
          <Count n={t.count} />
        </a>
      ))}
    </nav>
  );
}
