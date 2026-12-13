import type { UsagePool } from "@warmbuild/api";
import { Context, Effect, Layer, Option } from "effect";
import { UsageDataset } from "./bindings.ts";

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
] as const;
export type Counter = (typeof Counters)[number];

const dataPoint = (event: UsageEvent): AnalyticsEngineDataPoint => ({
  indexes: [event.tenantId],
  blobs: [
    event.kind,
    event.tenantId,
    event.repository,
    event.ref,
    event.build,
    event.subject,
    event.pool,
  ],
  doubles: Counters.map((counter) => event.counters[counter] ?? 0),
});

export class Usage extends Context.Service<
  Usage,
  { readonly record: (event: UsageEvent) => Effect.Effect<void> }
>()("warmbuild/Usage") {
  static readonly live = (dataset: AnalyticsEngineDataset) =>
    Layer.succeed(Usage, {
      record: (event) => Effect.sync(() => dataset.writeDataPoint(dataPoint(event))),
    });

  static readonly unconfigured = Layer.succeed(Usage, { record: () => Effect.void });

  static readonly layer = Layer.unwrap(
    Effect.gen(function* () {
      const dataset = yield* UsageDataset;
      return Option.match(dataset, { onNone: () => Usage.unconfigured, onSome: Usage.live });
    }),
  );

  static readonly memory = (events: Array<UsageEvent>) =>
    Layer.succeed(Usage, { record: (event) => Effect.sync(() => void events.push(event)) });
}
