import { basename } from "node:path";
import type { BuildLog, TestRun } from "@warmbuild/api/ci-report/ci-report";
import { Array as Arr, Duration, Effect, Order, Result } from "effect";
import { parseActivityLog } from "@warmbuild/xcode/activity-log";
import type { BundleTests } from "@warmbuild/crash/collect";
import { recentBuildLogs, recentResultBundles } from "@warmbuild/xcode/derived-data";
import { readBytesIfPresent } from "@warmbuild/core/files";
import { readXcresult } from "@warmbuild/xcode/xcresult";
import { Xcrun } from "@warmbuild/xcode/xcrun";
import { summarizeBuild } from "./build/summary.ts";
import { activityLogFromXcresult } from "./build/xcresult-activity-log.ts";
import { summarizeTests } from "./test-summary.ts";

const PROBLEM_CHARS = 200;
const SAME_BUILD_MS = 5_000;

const buildFromLog = (file: string, problems: Array<string>) =>
  Effect.gen(function* () {
    const present = yield* readBytesIfPresent(file);
    const bytes = present ?? new Uint8Array(0);
    const parsed = parseActivityLog(bytes);
    if (Result.isSuccess(parsed)) return [summarizeBuild(parsed.success)];
    problems.push(`build log ${basename(file)}: ${parsed.failure.message.slice(0, PROBLEM_CHARS)}`);
    return [];
  });

const buildsFromLogs = (logs: ReadonlyArray<string>, problems: Array<string>) =>
  Effect.map(
    Effect.forEach(logs, (file) => buildFromLog(file, problems)),
    (builds) => builds.flat(),
  );

interface BundleReading {
  readonly builds: Array<BuildLog>;
  readonly tests: Array<TestRun>;
  readonly bundleTests: Array<BundleTests>;
  readonly problems: Array<string>;
}

const isSameBuild = (a: BuildLog, b: BuildLog) =>
  a.title === b.title && Math.abs(a.startedAt - b.startedAt) < SAME_BUILD_MS;

const unreadable = (name: string) =>
  Effect.gen(function* () {
    const xcrun = yield* Xcrun;
    const usedUp = yield* xcrun.budgetUsedUp;
    if (!usedUp) {
      return `result bundle ${name}: xcresulttool could not read it`;
    }
    const budget = Math.round(Duration.toSeconds(xcrun.budget));
    return (
      `result bundle ${name}: test results skipped: xcresulttool slow (budget ${budget} s; ` +
      "raise it with report-budget)"
    );
  });

// A test action's build is also in Logs/Build; a build-only bundle's is not.
const readBundle = (bundle: string, reading: BundleReading) =>
  Effect.gen(function* () {
    const name = basename(bundle);
    const data = yield* readXcresult(bundle);
    if (data.tests) reading.bundleTests.push({ path: bundle, tests: data.tests.tests });
    if (!data.tests && !data.buildLog) {
      const problem = yield* unreadable(name);
      reading.problems.push(problem);
      return;
    }
    if (data.buildLog?.subsections?.length) {
      const build = summarizeBuild(activityLogFromXcresult(data.buildLog));
      if (!reading.builds.some((known) => isSameBuild(known, build))) reading.builds.push(build);
    }
    if (data.tests) reading.tests.push(summarizeTests(data.tests));
  });

const readBundles = (bundles: ReadonlyArray<string>, builds: Array<BuildLog>) =>
  Effect.gen(function* () {
    const reading: BundleReading = { builds, tests: [], bundleTests: [], problems: [] };
    for (const bundle of bundles) yield* readBundle(bundle, reading);
    return reading;
  });

const byStart = Order.mapInput(
  Order.Number,
  (run: { readonly startedAt: number }) => run.startedAt,
);

export const readRuns = (
  derived: ReadonlyArray<string>,
  options: { readonly since: number; readonly roots: ReadonlyArray<string> },
  problems: Array<string>,
) =>
  Effect.gen(function* () {
    const logs = yield* recentBuildLogs(derived, options.since);
    const logBuilds = yield* buildsFromLogs(logs, problems);
    const bundles = yield* recentResultBundles(derived, options.roots, options.since);
    const fromBundles = yield* readBundles(bundles, logBuilds);
    problems.push(...fromBundles.problems);
    return {
      builds: Arr.sort(fromBundles.builds, byStart),
      tests: Arr.sort(fromBundles.tests, byStart),
      bundleTests: fromBundles.bundleTests,
    };
  });
