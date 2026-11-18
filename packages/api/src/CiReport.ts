import { Schema } from "effect";
import { Crash, MAX_CRASHES } from "./Crashes.ts";

import { Changes, ModuleStructure } from "./Modules.ts";
import { JobEnvironment } from "./Environment.ts";
import { BuildCacheability, PackageResolution } from "./Cacheability.ts";
import { MAX_TYPECHECK_ENTRIES, TypecheckEntry, TypecheckRun } from "./Typecheck.ts";

export const MAX_SELECTION_IDS = 3000;

// What the Action's post step learns about one CI job from the files Xcode left behind: build logs,
// result bundles and asset catalogs. Only names, durations, counts and sizes; never source code,
// command lines or log text.

export const Categories = ["compile", "cache", "assets", "link", "scripts", "other"] as const;
export type Category = (typeof Categories)[number];

const Ms = Schema.Number;
const Name = Schema.String.check(Schema.isMaxLength(300));

// Task time per kind of work. `taskMs` adds up every task (parallel tasks count each); `wallMs` is
// the time at least one such task ran; `soleMs` the time only such tasks ran, which is about what
// the build would save without them; `shareMs` its part of the build's wall time, the time several
// kinds run at once split evenly (idle time counts as other), so the shares add up to the build.
export const CategoryTime = Schema.Struct({ tasks: Schema.Int, taskMs: Ms, wallMs: Ms, soleMs: Ms, shareMs: Ms });
export type CategoryTime = typeof CategoryTime.Type;

export const TargetTime = Schema.Struct({
  name: Name,
  tasks: Schema.Int,
  taskMs: Ms,
  compileMs: Ms,
  cacheHits: Schema.Int,
  cacheMisses: Schema.Int,
  // Wall time while any of its Swift tasks ran (planning, emit-module, compile jobs): what a cache
  // miss of the module costs the build, its compile jobs running side by side.
  swiftWallMs: Schema.optional(Ms),
});
export type TargetTime = typeof TargetTime.Type;

export const SlowTask = Schema.Struct({
  // The task's rule, e.g. SwiftCompile, CompileAssetCatalogVariant, Ld.
  rule: Name,
  target: Name,
  // The file or product name the task works on, without its directory.
  item: Name,
  ms: Ms,
});
export type SlowTask = typeof SlowTask.Type;

// A build names this many compiler crashes: one broken statement fails every batch of its target.
export const MAX_COMPILER_CRASHES = 10;

export const CompilerCrash = Schema.Struct({
  // Relative to the checkout (or the bare file name when the file is not in it).
  file: Name,
  line: Schema.Int,
  target: Name,
  // The compiler crashed while recording a diagnostic for the compilation cache: the statement
  // has an error or a warning that the build never printed.
  hidesDiagnostic: Schema.Boolean,
});
export type CompilerCrash = typeof CompilerCrash.Type;

export const BuildLog = Schema.Struct({
  // The log's title, e.g. "Build Fixture" or "Test FixtureTests".
  title: Name,
  startedAt: Ms,
  wallMs: Ms,
  status: Schema.String,
  categories: Schema.Record(Schema.String, CategoryTime),
  // Time per rule, the way -showBuildTimingSummary lists it.
  rules: Schema.Array(Schema.Struct({ rule: Name, tasks: Schema.Int, taskMs: Ms })),
  targets: Schema.Array(TargetTime),
  slowTasks: Schema.Array(SlowTask),
  cacheHits: Schema.Int,
  cacheMisses: Schema.Int,
  // Slow type-checking and type-check failures in this build (Typecheck.ts): errors first, then
  // the slowest.
  typecheck: Schema.optional(Schema.Array(TypecheckEntry).check(Schema.isMaxLength(MAX_TYPECHECK_ENTRIES))),
  // Compile tasks that ran without the cache and why (Cacheability.ts).
  cacheability: Schema.optional(BuildCacheability),
  // Where the Swift compiler crashed while type-checking, instead of finishing the file.
  compilerCrashes: Schema.optional(
    Schema.Array(CompilerCrash).check(Schema.isMaxLength(MAX_COMPILER_CRASHES)),
  ),
});
export type BuildLog = typeof BuildLog.Type;

export const TestCase = Schema.Struct({
  // target/class/method as -only-testing takes it.
  id: Name,
  ms: Ms,
  result: Schema.String,
  // Runs of the test in this job, and how many failed: failed, then passed is a flaky test.
  runs: Schema.Int,
  failures: Schema.Int,
});
export type TestCase = typeof TestCase.Type;

// One test bundle's outcome in a test run, for the test-result cache.
export const TestBundle = Schema.Struct({
  name: Name,
  total: Schema.Int,
  passed: Schema.Int,
  failed: Schema.Int,
  skipped: Schema.Int,
  flaky: Schema.Int,
  ms: Ms,
});
export type TestBundle = typeof TestBundle.Type;

export const TestRun = Schema.Struct({
  title: Name,
  destination: Name,
  startedAt: Ms,
  wallMs: Ms,
  // From the end of the build to the first test: Simulator boot, install, launch.
  waitMs: Ms,
  // From the last test to the end of the action: collecting results, shutting down.
  afterMs: Ms,
  testMs: Ms,
  passed: Schema.Int,
  failed: Schema.Int,
  skipped: Schema.Int,
  flaky: Schema.Int,
  total: Schema.Int,
  // The slowest tests, every failed and every flaky one.
  cases: Schema.Array(TestCase),
  bundles: Schema.optional(Schema.Array(TestBundle).check(Schema.isMaxLength(100))),
  // The runtime it ran on with its build, e.g. "iOS Simulator 27.2 (24C55)" (Environment.ts).
  runtime: Schema.optional(Name),
});
export type TestRun = typeof TestRun.Type;

export const AssetCatalog = Schema.Struct({
  // Relative to the checkout.
  path: Name,
  images: Schema.Int,
  svg: Schema.Int,
  pdf: Schema.Int,
  // Images with "Preserve Vector Data": actool renders each of them at every scale and size.
  vectorPreserved: Schema.Int,
  bytes: Schema.Number,
});
export type AssetCatalog = typeof AssetCatalog.Type;

// Which tests the job's `warmbuild tests` selection ran, for misses and minutes saved.
export const TestSelection = Schema.Struct({
  // Everything ran; `reason` names the change that made it so.
  all: Schema.Boolean,
  reason: Name,
  base: Schema.NullOr(Name),
  changed: Schema.Int,
  selectedTests: Schema.Int,
  totalTests: Schema.Int,
  // target/suite, as -only-testing takes them.
  ids: Schema.Array(Name).check(Schema.isMaxLength(MAX_SELECTION_IDS)),
  targets: Schema.Array(Name).check(Schema.isMaxLength(500)),
});
export type TestSelection = typeof TestSelection.Type;

export const TestCacheKey = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));

// The earlier passing run a reused test target's result comes from.
export const TestResultSource = Schema.Struct({
  runId: Name,
  runAttempt: Schema.Int,
  sha: Name,
  ref: Name,
  at: Ms,
  tests: Schema.Int,
  durationMs: Ms,
});
export type TestResultSource = typeof TestResultSource.Type;

// What the test-result cache did with one test target (one test configuration's .xctest bundle).
// reused: not run, an earlier pass of the same products covers it; passed / failed: ran whole;
// partial: ran narrowed by -only-testing or -skip-testing, never recorded; unread: planned to run
// whole, but no result bundle of this job has it.
export const TestCacheStatus = Schema.Literals(["reused", "passed", "failed", "partial", "unread"]);
export type TestCacheStatus = typeof TestCacheStatus.Type;

export const TestCacheTarget = Schema.Struct({
  target: Name,
  configuration: Name,
  key: TestCacheKey,
  status: TestCacheStatus,
  tests: Schema.Int,
  durationMs: Ms,
  from: Schema.NullOr(TestResultSource),
});
export type TestCacheTarget = typeof TestCacheTarget.Type;

export const TestCache = Schema.Struct({
  // Why every target ran without looking (the input, a commit message token), or null.
  off: Schema.NullOr(Name),
  targets: Schema.Array(TestCacheTarget).check(Schema.isMaxLength(200)),
});
export type TestCache = typeof TestCache.Type;

export const CiReport = Schema.Struct({
  version: Schema.Literal(1),
  job: Schema.Struct({
    workflow: Name,
    job: Name,
    runId: Name,
    runAttempt: Schema.Int,
    sha: Name,
    ref: Name,
    event: Name,
    // Pull request number, when the job ran for one.
    pr: Schema.NullOr(Schema.Int),
    runner: Name,
    xcode: Name,
  }),
  startedAt: Ms,
  finishedAt: Ms,
  cache: Schema.NullOr(Schema.Struct({ hits: Schema.Int, misses: Schema.Int, bytesDown: Schema.Number, bytesUp: Schema.Number })),
  builds: Schema.Array(BuildLog).check(Schema.isMaxLength(20)),
  tests: Schema.Array(TestRun).check(Schema.isMaxLength(20)),
  catalogs: Schema.Array(AssetCatalog).check(Schema.isMaxLength(50)),
  // Compiled asset catalogs in the build products: product name and size.
  cars: Schema.Array(Schema.Struct({ product: Name, bytes: Schema.Number })).check(Schema.isMaxLength(50)),
  selection: Schema.optional(Schema.NullOr(TestSelection)),
  // Pull requests a push to the default branch merged (from the push's commit messages).
  merged: Schema.optional(Schema.Array(Schema.Int).check(Schema.isMaxLength(100))),
  testCache: Schema.optional(Schema.NullOr(TestCache)),
  // Apps and test runners that crashed during the job's tests (Crashes.ts).
  crashes: Schema.optional(Schema.Array(Crash).check(Schema.isMaxLength(MAX_CRASHES))),
  // Which targets had type-check timing (pull requests only), or why none did.
  typecheck: Schema.optional(Schema.NullOr(TypecheckRun)),
  // Pull requests: the Swift files they change. Default-branch jobs: the biggest modules' structure.
  changes: Schema.optional(Schema.NullOr(Changes)),
  modules: Schema.optional(Schema.NullOr(Schema.Array(ModuleStructure).check(Schema.isMaxLength(10)))),
  // The runner image and the runtimes the tests ran on (Environment.ts); Xcode is `job.xcode`.
  environment: Schema.optional(Schema.NullOr(JobEnvironment)),
  // Swift package resolution, from Logs/Package (Cacheability.ts).
  packages: Schema.optional(Schema.NullOr(PackageResolution)),
  // What could not be read, for support; never contents.
  problems: Schema.Array(Schema.String.check(Schema.isMaxLength(300))).check(Schema.isMaxLength(20)),
});
export type CiReport = typeof CiReport.Type;

export const MAX_REPORT_BYTES = 256 * 1024;
