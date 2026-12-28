import { Schema } from "effect";
import { Crash, MAX_CRASHES } from "./crashes.ts";

import { Changes, ModuleStructure } from "./modules.ts";
import { JobEnvironment } from "./environment.ts";
import { BuildCacheability, PackageResolution } from "./cacheability.ts";
import { MAX_TYPECHECK_ENTRIES, TypecheckEntry, TypecheckRun } from "./typecheck.ts";

export const MAX_SELECTION_IDS = 3000;

// Only names, durations, counts and sizes; never source code, command lines or log text.

export const Categories = ["compile", "cache", "assets", "link", "scripts", "other"] as const;
export type Category = (typeof Categories)[number];

const Ms = Schema.Number;
const Name = Schema.String.check(Schema.isMaxLength(300));

export const CategoryTime = Schema.Struct({
  tasks: Schema.Int,
  taskMs: Ms,
  wallMs: Ms,
  soleMs: Ms,
  shareMs: Ms,
});
export type CategoryTime = typeof CategoryTime.Type;

export const TargetTime = Schema.Struct({
  name: Name,
  tasks: Schema.Int,
  taskMs: Ms,
  compileMs: Ms,
  cacheHits: Schema.Int,
  cacheMisses: Schema.Int,
  swiftWallMs: Schema.optional(Ms),
});
export type TargetTime = typeof TargetTime.Type;

export const SlowTask = Schema.Struct({
  rule: Name,
  target: Name,
  item: Name,
  ms: Ms,
});
export type SlowTask = typeof SlowTask.Type;

export const MAX_COMPILER_CRASHES = 10;

export const CompilerCrash = Schema.Struct({
  file: Name,
  line: Schema.Int,
  target: Name,
  hidesDiagnostic: Schema.Boolean,
});
export type CompilerCrash = typeof CompilerCrash.Type;

export const BuildLog = Schema.Struct({
  title: Name,
  startedAt: Ms,
  wallMs: Ms,
  status: Schema.String,
  categories: Schema.Record(Schema.String, CategoryTime),
  rules: Schema.Array(Schema.Struct({ rule: Name, tasks: Schema.Int, taskMs: Ms })),
  targets: Schema.Array(TargetTime),
  slowTasks: Schema.Array(SlowTask),
  cacheHits: Schema.Int,
  cacheMisses: Schema.Int,
  typecheck: Schema.optional(
    Schema.Array(TypecheckEntry).check(Schema.isMaxLength(MAX_TYPECHECK_ENTRIES)),
  ),
  cacheability: Schema.optional(BuildCacheability),
  compilerCrashes: Schema.optional(
    Schema.Array(CompilerCrash).check(Schema.isMaxLength(MAX_COMPILER_CRASHES)),
  ),
});
export type BuildLog = typeof BuildLog.Type;

export const TestCase = Schema.Struct({
  id: Name,
  ms: Ms,
  result: Schema.String,
  runs: Schema.Int,
  failures: Schema.Int,
});
export type TestCase = typeof TestCase.Type;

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
  waitMs: Ms,
  afterMs: Ms,
  testMs: Ms,
  passed: Schema.Int,
  failed: Schema.Int,
  skipped: Schema.Int,
  flaky: Schema.Int,
  total: Schema.Int,
  cases: Schema.Array(TestCase),
  bundles: Schema.optional(Schema.Array(TestBundle).check(Schema.isMaxLength(100))),
  runtime: Schema.optional(Name),
});
export type TestRun = typeof TestRun.Type;

export const AssetCatalog = Schema.Struct({
  path: Name,
  images: Schema.Int,
  svg: Schema.Int,
  pdf: Schema.Int,
  vectorPreserved: Schema.Int,
  bytes: Schema.Number,
});
export type AssetCatalog = typeof AssetCatalog.Type;

export const TestSelection = Schema.Struct({
  all: Schema.Boolean,
  reason: Name,
  base: Schema.NullOr(Name),
  baseline: Schema.optional(Schema.NullOr(Name)),
  changed: Schema.Int,
  selectedTests: Schema.Int,
  totalTests: Schema.Int,
  ids: Schema.Array(Name).check(Schema.isMaxLength(MAX_SELECTION_IDS)),
  targets: Schema.Array(Name).check(Schema.isMaxLength(500)),
});
export type TestSelection = typeof TestSelection.Type;

export const TestCacheKey = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));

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
    pr: Schema.NullOr(Schema.Int),
    runner: Name,
    xcode: Name,
  }),
  startedAt: Ms,
  finishedAt: Ms,
  cache: Schema.NullOr(
    Schema.Struct({
      hits: Schema.Int,
      misses: Schema.Int,
      bytesDown: Schema.Number,
      bytesUp: Schema.Number,
    }),
  ),
  builds: Schema.Array(BuildLog).check(Schema.isMaxLength(20)),
  tests: Schema.Array(TestRun).check(Schema.isMaxLength(20)),
  catalogs: Schema.Array(AssetCatalog).check(Schema.isMaxLength(50)),
  cars: Schema.Array(Schema.Struct({ product: Name, bytes: Schema.Number })).check(
    Schema.isMaxLength(50),
  ),
  selection: Schema.optional(Schema.NullOr(TestSelection)),
  merged: Schema.optional(Schema.Array(Schema.Int).check(Schema.isMaxLength(100))),
  testCache: Schema.optional(Schema.NullOr(TestCache)),
  crashes: Schema.optional(Schema.Array(Crash).check(Schema.isMaxLength(MAX_CRASHES))),
  typecheck: Schema.optional(Schema.NullOr(TypecheckRun)),
  changes: Schema.optional(Schema.NullOr(Changes)),
  modules: Schema.optional(
    Schema.NullOr(Schema.Array(ModuleStructure).check(Schema.isMaxLength(10))),
  ),
  environment: Schema.optional(Schema.NullOr(JobEnvironment)),
  packages: Schema.optional(Schema.NullOr(PackageResolution)),
  problems: Schema.Array(Schema.String.check(Schema.isMaxLength(300))).check(
    Schema.isMaxLength(20),
  ),
});
export type CiReport = typeof CiReport.Type;

export const MAX_REPORT_BYTES = 256 * 1024;
