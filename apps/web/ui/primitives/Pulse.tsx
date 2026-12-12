import "./Pulse.css";
import type { CSSProperties, ReactNode } from "react";
import { Icon } from "./Icon.tsx";
import { Tooltip } from "./Tooltip.tsx";

// The dashboard's "warmth" vocabulary, the same as the landing's build timeline: ember is work that
// came from the cache, gray is work that compiled. A hit rate is drawn as a mix of the two.

/** 0..1 → a colour between cold (gray) and warm (ember). Hit rates under `floor` read as fully cold. */
export const heat = (share: number, floor = 0.5): CSSProperties => {
  const t = Math.max(0, Math.min(1, (share - floor) / (1 - floor)));
  return { "--heat": `${Math.round(t * 100)}%` } as CSSProperties;
};

/** The page's one big number, with what it is and how it moved. */
export function Figure({
  label,
  value,
  sub,
  delta,
  warm,
}: {
  readonly label: ReactNode;
  readonly value: ReactNode;
  readonly sub?: ReactNode | undefined;
  /** E.g. "+4 pts vs the week before"; `up` decides its colour, not its sign. */
  readonly delta?: { readonly text: string; readonly good: boolean } | undefined;
  readonly warm?: boolean | undefined;
}) {
  return (
    <div className="figure">
      <span className="figure-label">{label}</span>
      <span className="figure-value" data-warm={warm ? "" : undefined}>
        {value}
      </span>
      {(sub || delta) && (
        <span className="figure-sub">
          {delta && (
            <span className="figure-delta" data-good={delta.good ? "" : undefined}>
              {delta.text}
            </span>
          )}
          {sub}
        </span>
      )}
    </div>
  );
}

/** Small figures beside the big one: label over value, hairlines between. */
export function FigureRow({ children }: { readonly children: ReactNode }) {
  return <dl className="figure-row">{children}</dl>;
}
export function MiniFigure({
  label,
  value,
  sub,
}: {
  readonly label: string;
  readonly value: ReactNode;
  readonly sub?: ReactNode | undefined;
}) {
  return (
    <div className="mini-figure">
      <dt>{label}</dt>
      <dd className="mini-figure-value">{value}</dd>
      {sub && <dd className="mini-figure-sub">{sub}</dd>}
    </div>
  );
}

export interface HeatBar {
  readonly key: string;
  /** Bar height, e.g. builds that day. */
  readonly value: number;
  /** 0..1, e.g. that day's hit rate; null draws the bar neutral. */
  readonly share: number | null;
  readonly tip: ReactNode;
}

/** Columns whose height is a count and whose colour is a rate: builds per day, warm by hit rate. */
export function HeatBars({
  label,
  bars,
  axis,
  legend,
}: {
  readonly label: string;
  readonly bars: ReadonlyArray<HeatBar>;
  readonly axis: readonly [ReactNode, ReactNode, ReactNode];
  readonly legend?: readonly [string, string] | undefined;
}) {
  const max = Math.max(1, ...bars.map((b) => b.value));
  return (
    <figure className="heat-chart">
      <div className="heat-bars" role="img" aria-label={label}>
        {bars.map((b) => (
          <Tooltip key={b.key} content={b.tip}>
            <span
              className="heat-bar"
              data-none={b.share === null ? "" : undefined}
              style={{ ...heat(b.share ?? 0), height: `${Math.max(1.5, (b.value / max) * 100)}%` }}
            />
          </Tooltip>
        ))}
      </div>
      <div className="axis" aria-hidden="true">
        <span>{axis[0]}</span>
        <span>{axis[1]}</span>
        <span>{axis[2]}</span>
      </div>
      {legend && (
        <div className="heat-legend" aria-hidden="true">
          <span>{legend[0]}</span>
          <span className="heat-scale" />
          <span>{legend[1]}</span>
        </div>
      )}
    </figure>
  );
}

/** A hit rate in one table cell: the percentage over a short bar, warm by how high it is. */
export function HitRate({ hits, misses }: { readonly hits: number; readonly misses: number }) {
  const total = hits + misses;
  if (total === 0)
    return (
      <span className="hit-rate" data-none="">
        –
      </span>
    );
  const share = hits / total;
  return (
    <span
      className="hit-rate"
      style={heat(share)}
      title={`${hits.toLocaleString("en-US")} hits, ${misses.toLocaleString("en-US")} misses`}
    >
      <span className="hit-rate-text">{Math.round(share * 100)}%</span>
      <span className="hit-rate-track" aria-hidden="true">
        <span style={{ width: `${share * 100}%` }} />
      </span>
    </span>
  );
}

export interface Ranked {
  readonly key: string;
  readonly name: ReactNode;
  readonly sub?: ReactNode | undefined;
  readonly value: ReactNode;
  /** 0..1 of the longest row: the bar behind the name. */
  readonly size: number;
  /** 0..1 hit rate: tints the bar; omit for a neutral bar. */
  readonly share?: number | undefined;
  readonly href?: string | undefined;
}

/** A ranked list with a bar behind each row: slowest targets, busiest repositories. */
export function RankList({
  label,
  rows,
}: {
  readonly label: string;
  readonly rows: ReadonlyArray<Ranked>;
}) {
  return (
    <ol className="rank" aria-label={label}>
      {rows.map((r) => {
        const body = (
          <>
            <span className="rank-track">
              <span
                className="rank-bar"
                data-heat={r.share !== undefined ? "" : undefined}
                style={{
                  ...(r.share !== undefined ? heat(r.share) : {}),
                  width: `${Math.max(2, r.size * 100)}%`,
                }}
                aria-hidden="true"
              />
              <span className="rank-name">
                <span className="rank-main">{r.name}</span>
                {r.sub && <span className="rank-sub">{r.sub}</span>}
              </span>
            </span>
            <span className="rank-value">{r.value}</span>
          </>
        );
        return (
          <li key={r.key}>
            {r.href ? (
              <a className="rank-row" href={r.href}>
                {body}
              </a>
            ) : (
              <span className="rank-row">{body}</span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

export interface Step {
  readonly title: ReactNode;
  readonly body?: ReactNode | undefined;
  readonly done?: boolean | undefined;
}

/** A numbered checklist: what is done, and the next thing to do. The first open step is current. */
export function Steps({
  label,
  steps,
}: {
  readonly label: string;
  readonly steps: ReadonlyArray<Step>;
}) {
  const current = steps.findIndex((s) => !s.done);
  return (
    <ol className="steps" aria-label={label}>
      {steps.map((s, i) => (
        <li
          key={i}
          className="step"
          data-done={s.done ? "" : undefined}
          data-current={i === current ? "" : undefined}
          aria-current={i === current ? "step" : undefined}
        >
          <span className="step-mark" aria-hidden="true">
            {s.done ? <Icon name="check" /> : i + 1}
          </span>
          <div className="step-text">
            <span className="step-title">
              {s.title}
              {s.done && <span className="sr-only"> (done)</span>}
            </span>
            {s.body && <div className="step-body">{s.body}</div>}
          </div>
        </li>
      ))}
    </ol>
  );
}
