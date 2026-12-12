import "./skeleton.css";
import { Stack } from "./stack.tsx";

export function Skeleton({
  width = "100%",
  height = 14,
}: {
  readonly width?: number | string | undefined;
  readonly height?: number | undefined;
}) {
  return <span className="skel" style={{ width, height }} aria-hidden="true" />;
}

/** A loading placeholder shaped like a card with a title and some rows. */
export function SkeletonCard({
  rows = 3,
  label = "Loading",
}: {
  readonly rows?: number | undefined;
  readonly label?: string | undefined;
}) {
  return (
    <div className="card" aria-busy="true" role="status" aria-label={label}>
      <div className="card-body">
        <Stack gap={3}>
          <Skeleton width={180} height={18} />
          {Array.from({ length: rows }, (_, i) => (
            <Skeleton key={i} width={`${90 - i * 12}%`} />
          ))}
        </Stack>
      </div>
    </div>
  );
}

/** A loading placeholder shaped like a card holding a table: a header row and `rows` lines. */
export function SkeletonTable({
  rows = 6,
  label = "Loading",
}: {
  readonly rows?: number | undefined;
  readonly label?: string | undefined;
}) {
  return (
    <div className="card skel-table" aria-busy="true" role="status" aria-label={label}>
      <div className="skel-row skel-head">
        <Skeleton width={120} height={10} />
        <Skeleton width={64} height={10} />
      </div>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="skel-row">
          <span className="skel-two">
            <Skeleton width={`${46 - (i % 3) * 8}%`} height={12} />
            <Skeleton width={`${28 - (i % 2) * 6}%`} height={10} />
          </span>
          <Skeleton width={72} height={20} />
          <Skeleton width={56} height={12} />
        </div>
      ))}
    </div>
  );
}
