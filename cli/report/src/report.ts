import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { BuildLog, CiReport, TestRun } from "@warmbuild/api/CiReport";
import { Clock, Duration, Effect, Result } from "effect";
import { parseActivityLog } from "@warmbuild/xcode/activity-log";
import { activityLogFromXcresult, summarizeBuild } from "./build-summary.ts";
import { findCars, scanCatalogs } from "@warmbuild/xcode/catalogs";
import { type BundleTests, collectCrashes } from "@warmbuild/crash/collect";
import {
  findDerivedData,
  productsDirs,
  recentBuildLogs,
  recentResultBundles,
} from "@warmbuild/xcode/derived-data";
import {
  githubEventName,
  imageOs,
  imageVersion,
  runnerTemp,
  selectionFile,
  stepCacheDirectory,
  testCachePlanFile,
  typecheckPlanFile,
} from "@warmbuild/core/environment-variables";
import { readBytesIfPresent } from "@warmbuild/core/files";
import { readModuleStructure } from "@warmbuild/typecheck/module-structure";
import { fit } from "./report-fit.ts";
import {
  cacheOf,
  jobOf,
  mergedOf,
  selectionOf,
  stepCacheOf,
  testCacheOf,
  withSteps,
} from "./report-inputs.ts";
import { commandOutput } from "@warmbuild/core/run-command";
import { packagesOf } from "@warmbuild/xcode/swift-packages";
import { summarizeTests } from "./test-summary.ts";
import { finishTypecheck } from "@warmbuild/typecheck/collect";
import { xcodeFromPlist } from "@warmbuild/xcode/xcode-version";
import { readXcresult } from "@warmbuild/xcode/xcresult";
import { Xcrun } from "@warmbuild/xcode/xcrun";

// Collects the CI report for the builds and tests that ran since `since`, from the files Xcode
// wrote: DerivedData logs and result bundles below `roots`, asset catalogs in `workspace`. Every
// xcrun call goes through the `Xcrun` service and its shared budget; what does not fit is named
// in `problems`.

export interface CollectOptions {
  readonly since: number;
  readonly workspace: string;
  readonly roots: ReadonlyArray<string>;
  readonly statsFile?: string | undefined;
  // Where macOS writes crash reports (default ~/Library/Logs/DiagnosticReports).
  readonly diagnosticReports?: ReadonlyArray<string>;
}

// A problem names the file and the start of what went wrong.
const PROBLEM_CHARS = 200;
const MAX_PROBLEMS = 20;
const MAX_RUNTIMES = 10;
// Report fields hold 300 characters.
const FIELD_CHARS = 300;
// A result bundle's build log within this of a build log with the same title is that build.
const SAME_BUILD_MS = 5_000;
// git lists the index; a huge monorepo still answers well within this.
const LS_FILES_TIMEOUT = "30 seconds";

// ---- Build logs

const buildFromLog = (file: string, problems: Array<string>) =>
  Effect.gen(function* () {
    const bytes = (yield* readBytesIfPresent(file)) ?? new Uint8Array(0);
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

// ---- Result bundles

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
    if (!(yield* xcrun.budgetUsedUp)) {
      return `result bundle ${name}: xcresulttool could not read it`;
    }
    const budget = Math.round(Duration.toSeconds(xcrun.budget));
    return (
      `result bundle ${name}: test results skipped: xcresulttool slow (budget ${budget} s; ` +
      "raise it with report-budget)"
    );
  });

// One bundle's tests, and its build when it is not one of the build logs already: the build of a
// test action is also in Logs/Build; a build-only bundle's is not.
const readBundle = (bundle: string, reading: BundleReading) =>
  Effect.gen(function* () {
    const name = basename(bundle);
    const data = yield* readXcresult(bundle);
    if (data.tests) reading.bundleTests.push({ path: bundle, tests: data.tests.tests });
    if (!data.tests && !data.buildLog) {
      reading.problems.push(yield* unreadable(name));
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

// ---- The rest of the job

// The selected Xcode's version.plist, else `xcodebuild -version` on one line.
const xcodeVersion = Effect.gen(function* () {
  const fromPlist = yield* xcodeFromPlist();
  if (fromPlist) return fromPlist;
  const xcrun = yield* Xcrun;
  const printed = (yield* xcrun.run(["xcodebuild", "-version"])) ?? "";
  return printed.trim().split("\n").join(" ");
});

// The biggest modules' structure, from the checkout as it is (no history needed), on pushes only:
// module advice compares it with the pull requests merged before.
const modulesOf = (workspace: string) =>
  Effect.gen(function* () {
    if ((yield* githubEventName) !== "push") return null;
    const listed = yield* Effect.option(
      commandOutput("git", ["-C", workspace, "ls-files", "-z"], { timeout: LS_FILES_TIMEOUT }),
    );
    if (listed._tag === "None") return null;
    return yield* readModuleStructure(workspace, listed.value.split("\0").filter(Boolean));
  });

const crashesTmp = Effect.map(runnerTemp, (temporary) =>
  join(temporary || tmpdir(), `warmbuild-crashes-${process.pid}`),
);

const environmentOf = (tests: ReadonlyArray<TestRun>) =>
  Effect.gen(function* () {
    const environment: CiReport["environment"] = {
      image: (yield* imageVersion)?.slice(0, FIELD_CHARS) || null,
      imageOs: (yield* imageOs)?.slice(0, FIELD_CHARS) || null,
      runtimes: [...new Set(tests.flatMap((run) => (run.runtime ? [run.runtime] : [])))].slice(
        0,
        MAX_RUNTIMES,
      ),
    };
    return environment;
  });

// Without a start time (outside the Action) the job starts with its first build or test.
const startOf = (
  since: number,
  builds: ReadonlyArray<BuildLog>,
  tests: ReadonlyArray<TestRun>,
  now: number,
) => {
  if (since) return Math.round(since);
  const starts = [...builds.map((build) => build.startedAt), ...tests.map((run) => run.startedAt)];
  return Math.round(Math.min(...starts, now));
};

const byStart = <T extends { readonly startedAt: number }>(a: T, b: T) => a.startedAt - b.startedAt;

export const collect = Effect.fn("collect")(function* (options: CollectOptions) {
  const xcrun = yield* Xcrun;
  const problems: Array<string> = [];
  const derived = yield* findDerivedData(options.roots);

  const logBuilds = yield* buildsFromLogs(yield* recentBuildLogs(derived, options.since), problems);
  const bundles = yield* recentResultBundles(derived, options.roots, options.since);
  const fromBundles = yield* readBundles(bundles, logBuilds);
  problems.push(...fromBundles.problems);
  const builds = fromBundles.builds.sort(byStart);
  const typecheck = yield* finishTypecheck(builds, options.workspace, yield* typecheckPlanFile);
  const tests = fromBundles.tests.sort(byStart);

  // Crash reports, symbolicated here; nothing runs when no test crashed and macOS wrote no report.
  const crash = yield* collectCrashes({
    since: options.since,
    bundles: fromBundles.bundleTests,
    products: productsDirs(derived),
    tmp: yield* crashesTmp,
    ...(options.diagnosticReports ? { diagnosticReports: options.diagnosticReports } : {}),
  });
  problems.push(...crash.problems);
  if (crash.crashes.length > 0 && (yield* xcrun.budgetUsedUp)) {
    problems.push(
      "crash reports: symbolication cut short: report budget used up (raise report-budget)",
    );
  }

  const xcode = yield* xcodeVersion;
  const now = yield* Clock.currentTimeMillis;
  const job = yield* jobOf(xcode);
  const cache = yield* cacheOf(options.statsFile);
  const catalogs = yield* scanCatalogs(options.workspace);
  const cars = yield* findCars(productsDirs(derived));
  const selection = yield* selectionOf(yield* selectionFile);
  const merged = yield* mergedOf();
  const testTargets = yield* testCacheOf(yield* testCachePlanFile, tests);
  const testCache = withSteps(testTargets, yield* stepCacheOf(yield* stepCacheDirectory));
  const modules = yield* modulesOf(options.workspace);
  const packages = yield* packagesOf(derived, options.since, options.workspace);
  problems.push(...packages.problems);

  const report: CiReport = {
    version: 1,
    job,
    startedAt: startOf(options.since, builds, tests, now),
    finishedAt: Math.round(now),
    cache,
    builds: typecheck.builds,
    tests,
    catalogs,
    cars,
    selection,
    merged,
    testCache,
    ...(crash.crashes.length > 0 ? { crashes: crash.crashes } : {}),
    typecheck: typecheck.run,
    changes: typecheck.changed ? { swift: typecheck.changed } : null,
    modules,
    packages: packages.packages,
    environment: yield* environmentOf(tests),
    problems: problems.slice(0, MAX_PROBLEMS),
  };
  return fit(report);
});
