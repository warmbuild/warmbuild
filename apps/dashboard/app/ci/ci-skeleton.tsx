import {
  Skeleton,
  SkeletonCard,
  SkeletonStats,
  SkeletonTable,
  type SkeletonColumn,
  Stack,
} from "@warmbuild/ui";

const FILTER_LABEL_WIDTH = 64;
const FILTER_LABEL_HEIGHT = 14;
const FILTER_CONTROL_HEIGHT = 32;
const REPOSITORY_FILTER_WIDTH = 320;
const JOB_FILTER_WIDTH = 240;
const MINUTES_ROWS = 9;
const MINUTES_ROW_HEIGHT = 34;
const MINUTES_COLUMNS: ReadonlyArray<SkeletonColumn> = [
  { width: 140 },
  {},
  { width: 60 },
  { width: 50 },
];
const TREND_HEIGHT = 349;
const TREND_BARS_HEIGHT = 170;
const CRASHES_HEIGHT = 188;
const CRASHES_ROWS = 2;

function SkeletonFilter({ width }: { readonly width: number }) {
  return (
    <Stack gap={2}>
      <Skeleton width={FILTER_LABEL_WIDTH} height={FILTER_LABEL_HEIGHT} />
      <Skeleton width={width} height={FILTER_CONTROL_HEIGHT} />
    </Stack>
  );
}

/** What the CI report draws before its data arrives: the filters, the four figures and the cards
 * of where the minutes go, the trend and the crashes, at the heights they take once loaded.
 * `filters` is false when the real repository picker is already on the page. */
export function CiSkeleton({ filters }: { readonly filters: boolean }) {
  return (
    <Stack gap={6}>
      {filters && (
        <Stack direction="row" gap={4}>
          <SkeletonFilter width={REPOSITORY_FILTER_WIDTH} />
          <SkeletonFilter width={JOB_FILTER_WIDTH} />
        </Stack>
      )}
      <SkeletonStats label="Loading the CI report" />
      <SkeletonTable
        titled
        rows={MINUTES_ROWS}
        rowHeight={MINUTES_ROW_HEIGHT}
        columns={MINUTES_COLUMNS}
        label="Loading where the minutes go"
      />
      <SkeletonCard
        bars
        rowHeight={TREND_BARS_HEIGHT}
        minHeight={TREND_HEIGHT}
        label="Loading the trend"
      />
      <SkeletonCard rows={CRASHES_ROWS} minHeight={CRASHES_HEIGHT} label="Loading the crashes" />
    </Stack>
  );
}
