import { NodeServices } from "@effect/platform-node";
import { ConfigProvider, Duration, Effect, Layer, Result } from "effect";
import { TestClock } from "effect/testing";
import { parseActivityLog } from "@warmbuild/xcode/activity-log";
import { DEFAULT_XCRUN_BUDGET, Xcrun } from "@warmbuild/xcode/xcrun";

export type FakeXcrun = (args: ReadonlyArray<string>) => string | undefined;

export interface ReportHarness {
  readonly env?: Record<string, string>;
  readonly xcrun?: FakeXcrun;
  readonly budgetMs?: number;
  readonly now?: number;
}

const noXcrun: FakeXcrun = () => undefined;

export const environment = (variables: Record<string, string> = {}) =>
  ConfigProvider.layer(
    ConfigProvider.fromEnvRecord({
      HOME: process.env.HOME ?? "",
      DEVELOPER_DIR: "/nonexistent/Xcode.app/Contents/Developer",
      ...variables,
    }),
  );

const xcrunLayer = (harness: ReportHarness) =>
  Xcrun.layerWith(
    (args) => Effect.sync(() => (harness.xcrun ?? noXcrun)(args)),
    harness.budgetMs === undefined ? DEFAULT_XCRUN_BUDGET : Duration.millis(harness.budgetMs),
  );

export const inReport = <A, E, R>(effect: Effect.Effect<A, E, R>, harness: ReportHarness = {}) =>
  Effect.gen(function* () {
    if (harness.now !== undefined) yield* TestClock.setTime(harness.now);
    return yield* effect.pipe(Effect.provide(xcrunLayer(harness)));
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, environment(harness.env))));

export const parsedLog = (gzipped: Uint8Array) => Result.getOrThrow(parseActivityLog(gzipped));
