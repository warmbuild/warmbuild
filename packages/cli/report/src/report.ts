import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BuildLog, CiReport, TestRun } from "@warmbuild/api/ci-report/ci-report";
import { Clock, Effect, Option } from "effect";
import { findCars, scanCatalogs } from "@warmbuild/xcode/catalogs";
import { type BundleTests, collectCrashes } from "@warmbuild/crash/collect";
import { findDerivedData, productsDirs } from "@warmbuild/xcode/derived-data";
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
import { readRuns } from "./report-runs.ts";
import { commandOutput } from "@warmbuild/core/process/run-command";
import { packagesOf } from "@warmbuild/xcode/swift-packages";
import { finishTypecheck } from "@warmbuild/typecheck/collect";
import { xcodeFromPlist } from "@warmbuild/xcode/xcode-version";
import { Xcrun } from "@warmbuild/xcode/xcrun";

export interface CollectOptions {
  readonly since: number;
  readonly workspace: string;
  readonly roots: ReadonlyArray<string>;
  readonly statsFile?: string | undefined;
  readonly diagnosticReports?: ReadonlyArray<string>;
}

const MAX_PROBLEMS = 20;
const MAX_RUNTIMES = 10;
const FIELD_CHARS = 300;
const LS_FILES_TIMEOUT = "30 seconds";

const xcodeVersion = Effect.gen(function* () {
  const fromPlist = yield* xcodeFromPlist();
  if (fromPlist) return fromPlist;
  const xcrun = yield* Xcrun;
  const printed = yield* xcrun.run(["xcodebuild", "-version"]);
  return (printed ?? "").trim().split("\n").join(" ");
});

const modulesOf = (workspace: string) =>
  Effect.gen(function* () {
    const eventName = yield* githubEventName;
    if (eventName !== "push") return null;
    const listed = yield* Effect.option(
      commandOutput("git", ["-C", workspace, "ls-files", "-z"], { timeout: LS_FILES_TIMEOUT }),
    );
    if (Option.isNone(listed)) return null;
    return yield* readModuleStructure(workspace, listed.value.split("\0").filter(Boolean));
  });

const crashesTmp = Effect.map(runnerTemp, (temporary) =>
  join(temporary || tmpdir(), `warmbuild-crashes-${process.pid}`),
);

const environmentOf = (tests: ReadonlyArray<TestRun>) =>
  Effect.gen(function* () {
    const image = yield* imageVersion;
    const os = yield* imageOs;
    const environment: CiReport["environment"] = {
      image: image?.slice(0, FIELD_CHARS) || null,
      imageOs: os?.slice(0, FIELD_CHARS) || null,
      runtimes: [...new Set(tests.flatMap((run) => (run.runtime ? [run.runtime] : [])))].slice(
        0,
        MAX_RUNTIMES,
      ),
    };
    return environment;
  });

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

const crashesOf = (
  options: CollectOptions,
  derived: ReadonlyArray<string>,
  bundleTests: Array<BundleTests>,
  problems: Array<string>,
) =>
  Effect.gen(function* () {
    const xcrun = yield* Xcrun;
    const tmp = yield* crashesTmp;
    const crash = yield* collectCrashes({
      since: options.since,
      bundles: bundleTests,
      products: productsDirs(derived),
      tmp,
      ...(options.diagnosticReports ? { diagnosticReports: options.diagnosticReports } : {}),
    });
    problems.push(...crash.problems);
    if (crash.crashes.length === 0) return crash.crashes;
    const usedUp = yield* xcrun.budgetUsedUp;
    if (usedUp) {
      problems.push(
        "crash reports: symbolication cut short: report budget used up (raise report-budget)",
      );
    }
    return crash.crashes;
  });

const testCacheWithSteps = (tests: ReadonlyArray<TestRun>) =>
  Effect.gen(function* () {
    const planFile = yield* testCachePlanFile;
    const testTargets = yield* testCacheOf(planFile, tests);
    const stepDirectory = yield* stepCacheDirectory;
    const steps = yield* stepCacheOf(stepDirectory);
    return withSteps(testTargets, steps);
  });

export const collect = Effect.fn("collect")(function* (options: CollectOptions) {
  const problems: Array<string> = [];
  const derived = yield* findDerivedData(options.roots);
  const { builds, tests, bundleTests } = yield* readRuns(derived, options, problems);
  const typecheckPlan = yield* typecheckPlanFile;
  const typecheck = yield* finishTypecheck(builds, options.workspace, typecheckPlan);
  const crashes = yield* crashesOf(options, derived, bundleTests, problems);

  const xcode = yield* xcodeVersion;
  const now = yield* Clock.currentTimeMillis;
  const job = yield* jobOf(xcode);
  const cache = yield* cacheOf(options.statsFile);
  const catalogs = yield* scanCatalogs(options.workspace);
  const cars = yield* findCars(productsDirs(derived));
  const selectionPath = yield* selectionFile;
  const selection = yield* selectionOf(selectionPath);
  const merged = yield* mergedOf();
  const testCache = yield* testCacheWithSteps(tests);
  const modules = yield* modulesOf(options.workspace);
  const packages = yield* packagesOf(derived, options.since, options.workspace);
  problems.push(...packages.problems);
  const environment = yield* environmentOf(tests);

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
    ...(crashes.length > 0 ? { crashes } : {}),
    typecheck: typecheck.run,
    changes: typecheck.changed ? { swift: typecheck.changed } : null,
    modules,
    packages: packages.packages,
    environment,
    problems: problems.slice(0, MAX_PROBLEMS),
  };
  return fit(report);
});
