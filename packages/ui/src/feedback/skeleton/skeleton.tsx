import "./skeleton.css";
import { Stat, Stats } from "../../data-display/stat.tsx";
import { Stack } from "../../layout/stack.tsx";
import { DESCRIPTION_WIDTH, FIRST_LINE_WIDTH_PERCENT, TITLE_WIDTH } from "./skeleton-sizes.ts";

const DEFAULT_STAT_COUNT = 4;
const STAT_LABEL_WIDTH = "56%";
const STAT_VALUE_WIDTH = "38%";
const STAT_SUB_WIDTH = "70%";
const LINE_WIDTH_STEP_PERCENT = 11;
const DEFAULT_LINE_HEIGHT = 14;
const FIGURE_HEIGHT = 64;
const FIGURE_COUNT_ARRAY = [0, 1, 2, 3];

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
  figures = false,
  minHeight,
}: {
  readonly rows?: number | undefined;
  readonly label?: string | undefined;
  /** The height of the control or line the card holds, when it is taller than a text line. */
  readonly rowHeight?: number | undefined;
  /** The card holds a bar chart: draw its bars, rowHeight tall, instead of a block. */
  readonly bars?: boolean | undefined;
  /** A row of large figures above the bars, as a hit rate with its numbers has. */
  readonly figures?: boolean | undefined;
  /** The height of the whole card once loaded, when it holds more than the skeleton draws. */
  readonly minHeight?: number | undefined;
}) {
  return (
    <section
      className="card"
      style={{ minHeight }}
      aria-busy="true"
      role="status"
      aria-label={label}
    >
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
        {figures && (
          <div className="skel-figures">
            {FIGURE_COUNT_ARRAY.map((i) => (
              <Skeleton key={i} height={FIGURE_HEIGHT} />
            ))}
          </div>
        )}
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

const DEFAULT_BLOCK_ROWS = 6;
const DEFAULT_BLOCK_ROW_HEIGHT = 47;

/** Rows for the inside of a card that is itself drawn, such as a list still loading. */
export function SkeletonRows({
  count = DEFAULT_BLOCK_ROWS,
  rowHeight = DEFAULT_BLOCK_ROW_HEIGHT,
  label = "Loading",
}: {
  readonly count?: number | undefined;
  readonly rowHeight?: number | undefined;
  readonly label?: string | undefined;
}) {
  return (
    <div aria-busy="true" role="status" aria-label={label}>
      <Stack gap={2}>
        {Array.from({ length: count }, (_, i) => (
          <Skeleton key={i} height={rowHeight} />
        ))}
      </Stack>
    </div>
  );
}
