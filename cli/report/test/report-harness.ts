import { NodeServices } from "@effect/platform-node";
import { ConfigProvider, Duration, Effect, Layer, Result } from "effect";
import { TestClock } from "effect/testing";
import { parseActivityLog } from "@warmbuild/xcode/activity-log";
import { DEFAULT_XCRUN_BUDGET, Xcrun } from "@warmbuild/xcode/xcrun";

// Runs the CI report's Effects in tests: Node's file system and processes, the environment as a
// record (never the shell's), xcrun replaced by a function, and optionally a fixed clock.

export type FakeXcrun = (args: ReadonlyArray<string>) => string | undefined;

export interface ReportHarness {
  // Variables beside these defaults: no Xcode is selected, so the version comes from xcrun.
  readonly env?: Record<string, string>;
  readonly xcrun?: FakeXcrun;
  readonly budgetMs?: number;
  // What the clock reads, from before the xcrun budget starts.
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

// For `it.effect`, which provides the TestClock.
export const inReport = <A, E, R>(effect: Effect.Effect<A, E, R>, harness: ReportHarness = {}) =>
  Effect.gen(function* () {
    if (harness.now !== undefined) yield* TestClock.setTime(harness.now);
    return yield* effect.pipe(Effect.provide(xcrunLayer(harness)));
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, environment(harness.env))));

// A build log that must parse.
export const parsedLog = (gzipped: Uint8Array) => Result.getOrThrow(parseActivityLog(gzipped));
