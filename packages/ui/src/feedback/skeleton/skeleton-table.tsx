import "./skeleton.css";
import type { CSSProperties } from "react";
import { Skeleton, SkeletonText } from "./skeleton.tsx";
import { DESCRIPTION_WIDTH, FIRST_LINE_WIDTH_PERCENT, TITLE_WIDTH } from "./skeleton-sizes.ts";

const DEFAULT_ROW_HEIGHT = 54;
const SKELETON_TAB_WIDTHS = [44, 72, 84, 68];
const TAB_LABEL_HEIGHT = 14;

function SkeletonTabs() {
  return (
    <div className="skel-tabs">
      {SKELETON_TAB_WIDTHS.map((width) => (
        <Skeleton key={width} width={width} height={TAB_LABEL_HEIGHT} />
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
const ROW_WIDTH_CYCLE = 3;
const FIRST_DESCRIPTION_WIDTH = "62%";

const gridOf = (columns: ReadonlyArray<SkeletonColumn>) =>
  columns.map((c) => (c.width === undefined ? "minmax(0, 1fr)" : `${c.width}px`)).join(" ");

function SkeletonCell({ column, row }: { readonly column: SkeletonColumn; readonly row: number }) {
  if (column.shape === "pill") return <Skeleton width={PILL.width} height={PILL.height} />;
  if (column.shape === "button") return <Skeleton width={BUTTON.width} height={BUTTON.height} />;
  const textWidth = `${FIRST_LINE_WIDTH_PERCENT - (row % ROW_WIDTH_CYCLE) * ROW_WIDTH_STEP_PERCENT}%`;
  if (column.lines !== 2) return <Skeleton width={textWidth} height={TEXT_LINE_HEIGHT} />;
  return (
    <span className="skel-two">
      <Skeleton width={textWidth} height={TEXT_LINE_HEIGHT} />
      <Skeleton width="55%" height={NOTE_LINE_HEIGHT} />
    </span>
  );
}

function SkeletonTableHead({
  descriptionLines,
  action,
}: {
  readonly descriptionLines: number;
  readonly action: boolean;
}) {
  return (
    <header className="card-head skel-titled">
      <div>
        <h2 className="card-title">
          <SkeletonText width={TITLE_WIDTH} />
        </h2>
        {Array.from({ length: descriptionLines }, (_, i) => (
          <p key={i} className="card-desc">
            <SkeletonText width={i === 0 ? FIRST_DESCRIPTION_WIDTH : DESCRIPTION_WIDTH} />
          </p>
        ))}
      </div>
      {action && (
        <div className="card-actions">
          <Skeleton width={ACTION_WIDTH} height={BUTTON.height} />
        </div>
      )}
    </header>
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
      {titled && <SkeletonTableHead descriptionLines={descriptionLines} action={action} />}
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
