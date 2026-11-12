import "./Skeleton.css";
import { Stack } from "./Stack.tsx";

export function Skeleton({ width = "100%", height = 14 }: { readonly width?: number | string | undefined; readonly height?: number | undefined }) {
  return <span className="skel" style={{ width, height }} aria-hidden="true" />;
}

/** A loading placeholder shaped like a card with a title and some rows. */
export function SkeletonCard({ rows = 3, label = "Loading" }: { readonly rows?: number | undefined; readonly label?: string | undefined }) {
  return (
    <div className="card" aria-busy="true" role="status" aria-label={label}>
      <div className="card-body">
        <Stack gap={3}>
          <Skeleton width={180} height={18} />
          {Array.from({ length: rows }, (_, i) => <Skeleton key={i} width={`${90 - i * 12}%`} />)}
        </Stack>
      </div>
    </div>
  );
}
