import "./skeleton.css";
import type { CSSProperties } from "react";
import { Stat, Stats } from "../data-display/stat.tsx";
import { Stack } from "../layout/stack.tsx";

const DEFAULT_STAT_COUNT = 4;
const STAT_LABEL_WIDTH = "56%";
const STAT_VALUE_WIDTH = "38%";
const STAT_SUB_WIDTH = "70%";
const TITLE_WIDTH = 180;
const DESCRIPTION_WIDTH = "56%";
const FIRST_LINE_WIDTH_PERCENT = 92;
const LINE_WIDTH_STEP_PERCENT = 11;
const DEFAULT_LINE_HEIGHT = 14;
const DEFAULT_ROW_HEIGHT = 54;
const SKELETON_TAB_WIDTHS = [44, 72, 84, 68];

export function Skeleton({
  width = "100%",
  height = 14,
  radius,
}: {
  readonly width?: number | string | undefined;
  readonly height?: number | undefined;
  /** A corner radius other than the default, such as 50% for an avatar. */
  readonly radius?: number | string | undefined;
}) {
  return (
    <span className="skel" style={{ width, height, borderRadius: radius }} aria-hidden="true" />
  );
}

/** Stands in for a run of text. It sits on the line of the text around it, so the line keeps its
 * real height. */
export function SkeletonText({ width = "100%" }: { readonly width?: number | string | undefined }) {
  return <span className="skel skel-text" style={{ width }} aria-hidden="true" />;
}

export function SkeletonStats({
  count = DEFAULT_STAT_COUNT,
  label = "Loading figures",
}: {
  readonly count?: number | undefined;
  readonly label?: string | undefined;
}) {
  return (
    <div aria-busy="true" role="status" aria-label={label}>
      <Stats label={label}>
        {Array.from({ length: count }, (_, i) => (
          <Stat
            key={i}
            label={<SkeletonText width={STAT_LABEL_WIDTH} />}
            value={<SkeletonText width={STAT_VALUE_WIDTH} />}
            sub={<SkeletonText width={STAT_SUB_WIDTH} />}
          />
        ))}
      </Stats>
    </div>
  );
}

export function SkeletonCard({
  rows = 3,
  label = "Loading",
  rowHeight = DEFAULT_LINE_HEIGHT,
  bars = false,
}: {
  readonly rows?: number | undefined;
  readonly label?: string | undefined;
  /** The height of the control or line the card holds, when it is taller than a text line. */
  readonly rowHeight?: number | undefined;
  /** The card holds a bar chart: draw its bars, rowHeight tall, instead of a block. */
  readonly bars?: boolean | undefined;
}) {
  return (
    <section className="card" aria-busy="true" role="status" aria-label={label}>
      <header className="card-head">
        <div>
          <h2 className="card-title">
            <SkeletonText width={TITLE_WIDTH} />
          </h2>
          <p className="card-desc">
            <SkeletonText width={DESCRIPTION_WIDTH} />
          </p>
        </div>
      </header>
      <div className="card-body">
        {bars ? (
          <SkeletonBars height={rowHeight} />
        ) : (
          <Stack gap={3}>
            {Array.from({ length: rows }, (_, i) => (
              <Skeleton
                key={i}
                height={rowHeight}
                width={`${FIRST_LINE_WIDTH_PERCENT - i * LINE_WIDTH_STEP_PERCENT}%`}
              />
            ))}
          </Stack>
        )}
      </div>
    </section>
  );
}

/** Bar heights as a share of the chart's, uneven on purpose so it reads as data. */
const BAR_SHARES = [38, 62, 48, 80, 56, 40, 72, 52, 90, 66, 44, 78, 58, 34, 70, 50, 84, 60];

function SkeletonBars({ height }: { readonly height: number }) {
  return (
    <div className="skel-bars" style={{ height }} aria-hidden="true">
      {BAR_SHARES.map((share, i) => (
        <span key={i} className="skel" style={{ height: `${share}%` }} />
      ))}
    </div>
  );
}

function SkeletonTabs() {
  return (
    <div className="skel-tabs">
      {SKELETON_TAB_WIDTHS.map((width) => (
        <Skeleton key={width} width={width} height={14} />
      ))}
    </div>
  );
}

export interface SkeletonColumn {
  /** A fixed width in px. The column without one takes the rest of the row. */
  readonly width?: number | undefined;
  /** Text lines in a cell: a name over its note takes two. */
  readonly lines?: 1 | 2 | undefined;
  /** What the cell holds: a run of text, a badge or a button. */
  readonly shape?: "text" | "pill" | "button" | undefined;
}

const DEFAULT_COLUMNS: ReadonlyArray<SkeletonColumn> = [
  { lines: 2 },
  { width: 72, shape: "pill" },
  { width: 56 },
];
const PILL = { width: 72, height: 20 };
const BUTTON = { width: 64, height: 28 };
const ACTION_WIDTH = 88;
const HEAD_CELL_HEIGHT = 10;
const TEXT_LINE_HEIGHT = 12;
const NOTE_LINE_HEIGHT = 10;
const ROW_WIDTH_STEP_PERCENT = 18;

const gridOf = (columns: ReadonlyArray<SkeletonColumn>) =>
  columns.map((c) => (c.width === undefined ? "minmax(0, 1fr)" : `${c.width}px`)).join(" ");

function SkeletonCell({ column, row }: { readonly column: SkeletonColumn; readonly row: number }) {
  if (column.shape === "pill") return <Skeleton width={PILL.width} height={PILL.height} />;
  if (column.shape === "button") return <Skeleton width={BUTTON.width} height={BUTTON.height} />;
  const textWidth = `${FIRST_LINE_WIDTH_PERCENT - (row % 3) * ROW_WIDTH_STEP_PERCENT}%`;
  if (column.lines !== 2) return <Skeleton width={textWidth} height={TEXT_LINE_HEIGHT} />;
  return (
    <span className="skel-two">
      <Skeleton width={textWidth} height={TEXT_LINE_HEIGHT} />
      <Skeleton width="55%" height={NOTE_LINE_HEIGHT} />
    </span>
  );
}

export function SkeletonTable({
  rows = 6,
  label = "Loading",
  titled = false,
  descriptionLines = 1,
  action = false,
  tabs = false,
  rowHeight = DEFAULT_ROW_HEIGHT,
  columns = DEFAULT_COLUMNS,
}: {
  readonly rows?: number | undefined;
  readonly label?: string | undefined;
  /** The table sits under a card title and description. */
  readonly titled?: boolean | undefined;
  /** How many lines the description under the title takes. */
  readonly descriptionLines?: number | undefined;
  /** The card head has a button on its right. */
  readonly action?: boolean | undefined;
  /** The table sits under a row of tabs. */
  readonly tabs?: boolean | undefined;
  /** The height of a row of the real table. */
  readonly rowHeight?: number | undefined;
  /** The cells of a row, to line the skeleton up with the real table's columns. */
  readonly columns?: ReadonlyArray<SkeletonColumn> | undefined;
}) {
  const template = gridOf(columns);
  return (
    <div
      className="card skel-table"
      style={{ "--skel-row-height": `${rowHeight}px` } as CSSProperties}
      aria-busy="true"
      role="status"
      aria-label={label}
    >
      {tabs && <SkeletonTabs />}
      {titled && (
        <header className="card-head skel-titled">
          <div>
            <h2 className="card-title">
              <SkeletonText width={TITLE_WIDTH} />
            </h2>
            {Array.from({ length: descriptionLines }, (_, i) => (
              <p key={i} className="card-desc">
                <SkeletonText width={i === 0 ? "62%" : DESCRIPTION_WIDTH} />
              </p>
            ))}
          </div>
          {action && (
            <div className="card-actions">
              <Skeleton width={ACTION_WIDTH} height={BUTTON.height} />
            </div>
          )}
        </header>
      )}
      <div className="skel-row skel-head" style={{ gridTemplateColumns: template }}>
        {columns.map((_, i) => (
          <Skeleton key={i} width="60%" height={HEAD_CELL_HEIGHT} />
        ))}
      </div>
      {Array.from({ length: rows }, (_, row) => (
        <div key={row} className="skel-row" style={{ gridTemplateColumns: template }}>
          {columns.map((column, i) => (
            <SkeletonCell key={i} column={column} row={row} />
          ))}
        </div>
      ))}
    </div>
  );
}
