import "./chart.css";
import type { CSSProperties, ReactNode } from "react";
import { Tooltip } from "./tooltip.tsx";

/** A series colour from the categorical tokens (`--k-<key>`). */
export const series = (key: string): CSSProperties => ({ background: `var(--k-${key})` });

export const Swatch = ({ k }: { readonly k: string }) => (
  <span className="swatch" style={series(k)} aria-hidden="true" />
);

/** A legend entry: the swatch and its name. */
export const LegendName = ({
  k,
  children,
}: {
  readonly k: string;
  readonly children: ReactNode;
}) => (
  <span className="legend-name">
    <Swatch k={k} />
    {children}
  </span>
);

export interface Bar {
  readonly key: string;
  readonly value: number;
  readonly tip: ReactNode;
}

/** One series of bars, e.g. builds per day, with a tooltip per bar. */
export function BarChart({
  label,
  bars,
  axis,
}: {
  readonly label: string;
  readonly bars: ReadonlyArray<Bar>;
  readonly axis: readonly [ReactNode, ReactNode, ReactNode];
}) {
  const max = Math.max(1, ...bars.map((b) => b.value));
  return (
    <figure style={{ margin: 0 }}>
      <div className="bars" role="img" aria-label={label}>
        {bars.map((b) => (
          <Tooltip key={b.key} content={b.tip}>
            <span className="bar" style={{ height: `${(b.value / max) * 100}%` }} />
          </Tooltip>
        ))}
      </div>
      <div className="axis" aria-hidden="true">
        <span>{axis[0]}</span>
        <span>{axis[1]}</span>
        <span>{axis[2]}</span>
      </div>
    </figure>
  );
}

export interface Segment {
  readonly key: string;
  readonly value: number;
  readonly label: string;
}

/** One horizontal bar split into parts, e.g. where a job's time goes. */
export function SplitBar({
  label,
  segments,
}: {
  readonly label: string;
  readonly segments: ReadonlyArray<Segment>;
}) {
  return (
    <div className="split" role="img" aria-label={label}>
      {segments
        .filter((s) => s.value > 0)
        .map((s) => (
          <span key={s.key} style={{ ...series(s.key), flexGrow: s.value }} title={s.label} />
        ))}
    </div>
  );
}

export interface Column {
  readonly key: string;
  readonly total: number;
  readonly segments: ReadonlyArray<Segment>;
  readonly tip: ReactNode;
  readonly href?: string | undefined;
  readonly label: string;
  // Marks the column with a dashed line, e.g. the job where the environment changed.
  readonly mark?: boolean | undefined;
}

/** Stacked columns, oldest to newest, e.g. job time by kind of work. Columns with `href` are links. */
export function StackedColumns({
  label,
  columns,
  axis,
}: {
  readonly label: string;
  readonly columns: ReadonlyArray<Column>;
  readonly axis: readonly [ReactNode, ReactNode, ReactNode];
}) {
  const max = Math.max(1, ...columns.map((c) => c.total));
  return (
    <figure style={{ margin: 0 }}>
      <div
        className="bars"
        data-tall=""
        role={columns.some((c) => c.href) ? "group" : "img"}
        aria-label={label}
      >
        {columns.map((c) => {
          const sum = c.segments.reduce((a, s) => a + s.value, 0) || 1;
          const stack = (
            <span
              className="bar-stack"
              data-mark={c.mark ? "" : undefined}
              style={{ height: `${(c.total / max) * 100}%` }}
            >
              {c.segments
                .filter((s) => s.value > 0)
                .map((s) => (
                  <span key={s.key} style={{ ...series(s.key), flexGrow: s.value / sum }} />
                ))}
            </span>
          );
          return (
            <Tooltip key={c.key} content={c.tip}>
              {c.href ? (
                <a
                  href={c.href}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={c.label}
                  style={{ display: "flex", alignItems: "flex-end", width: "100%", height: "100%" }}
                >
                  {stack}
                </a>
              ) : (
                stack
              )}
            </Tooltip>
          );
        })}
      </div>
      <div className="axis" aria-hidden="true">
        <span>{axis[0]}</span>
        <span>{axis[1]}</span>
        <span>{axis[2]}</span>
      </div>
    </figure>
  );
}
