import type { UsagePool } from "@warmbuild/api";
import { Context, Effect, Layer } from "effect";
import { WorkerEnv } from "./env.ts";

// One Analytics Engine row per batch, session exchange or build report. The column layout is in
// docs/architecture.md; the web Worker's usage queries read the same positions.
export interface UsageEvent {
  readonly kind: "batch" | "session" | "build";
  readonly tenantId: string;
  readonly repository: string;
  readonly ref: string;
  readonly build: string;
  readonly subject: string;
  readonly pool: UsagePool;
  readonly counters: Partial<Record<Counter, number>>;
}

export const Counters = [
  "ops",
  "objectGets",
  "objectHits",
  "objectPuts",
  "kvGets",
  "kvHits",
  "kvPuts",
  "bundleGets",
  "bundleHits",
  "bundlePuts",
  "r2Reads",
  "r2Writes",
  "edgeHits",
  "bytesIn",
  "bytesOut",
  "hits",
  "misses",
  "durationMs",
  "denied",
  "invalid",
  // Bytes the store kept: bytesIn without the objects it had already, which the storage quota
  // counts. Appended last, so the positions above keep their meaning in older rows.
  "bytesStored",
] as const;
export type Counter = (typeof Counters)[number];

export class Usage extends Context.Service<Usage, { readonly record: (event: UsageEvent) => Effect.Effect<void> }>()(
  "warmbuild/Usage",
) {
  static readonly layer = Layer.effect(
    Usage,
    Effect.gen(function* () {
      const env = yield* WorkerEnv;
      return {
        record: (event) =>
          Effect.sync(() => {
            env.USAGE?.writeDataPoint({
              indexes: [event.tenantId],
              blobs: [event.kind, event.tenantId, event.repository, event.ref, event.build, event.subject, event.pool],
              doubles: Counters.map((c) => event.counters[c] ?? 0),
            });
          }),
      };
    }),
  );

  static readonly memory = (events: Array<UsageEvent>) =>
    Layer.succeed(Usage, { record: (event) => Effect.sync(() => void events.push(event)) });
}
