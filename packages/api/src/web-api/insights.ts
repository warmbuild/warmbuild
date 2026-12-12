import { Schema } from "effect";
import { CiReport } from "../ci-report/ci-report.ts";
import { Crash, CrashGroup } from "../ci-report/crashes.ts";
import { ModulesView } from "../ci-report/modules.ts";
import { EnvironmentView } from "../ci-report/environment.ts";
import { TypecheckView } from "../ci-report/typecheck.ts";

export const DayStats = Schema.Struct({
  day: Schema.String,
  builds: Schema.Number,
  hits: Schema.Number,
  misses: Schema.Number,
  bytesDown: Schema.Number,
  bytesUp: Schema.Number,
  durationMs: Schema.Number,
});
export type DayStats = typeof DayStats.Type;

export const Stats = Schema.Struct({
  available: Schema.Boolean,
  days: Schema.Array(DayStats),
  timeSavedMs: Schema.Number,
});
export type Stats = typeof Stats.Type;

export const Repository = Schema.Struct({
  repository: Schema.String,
  reports: Schema.Number,
  lastAt: Schema.Number,
});

const Split = Schema.Record(Schema.String, Schema.Number);

export const JobRow = Schema.Struct({
  id: Schema.Number,
  createdAt: Schema.Number,
  workflow: Schema.String,
  job: Schema.String,
  runId: Schema.String,
  runAttempt: Schema.Number,
  ref: Schema.String,
  sha: Schema.String,
  event: Schema.String,
  pr: Schema.NullOr(Schema.Number),
  wallMs: Schema.Number,
  split: Split,
  cacheHits: Schema.Number,
  cacheMisses: Schema.Number,
  passed: Schema.Number,
  failed: Schema.Number,
  flaky: Schema.Number,
  // Null when the report predates the count.
  cacheable: Schema.optional(Schema.NullOr(Schema.Number)),
  uncacheable: Schema.optional(Schema.NullOr(Schema.Number)),
  uploadedBytes: Schema.optional(Schema.NullOr(Schema.Number)),
});
export type JobRow = typeof JobRow.Type;

export const FindingView = Schema.Struct({
  kind: Schema.String,
  title: Schema.String,
  detail: Schema.String,
  fix: Schema.String,
  saveMs: Schema.NullOr(Schema.Number),
  items: Schema.Array(Schema.Struct({ name: Schema.String, value: Schema.String })),
});
export type FindingView = typeof FindingView.Type;

const SelectionMiss = Schema.Struct({
  test: Schema.String,
  sha: Schema.String,
  runId: Schema.String,
  at: Schema.Number,
  pr: Schema.Number,
});

export const SelectionView = Schema.Struct({
  jobs: Schema.Number,
  ranAll: Schema.Number,
  medianShare: Schema.Number,
  medianSelected: Schema.Number,
  medianTotal: Schema.Number,
  savedMsPerJob: Schema.Number,
  savedMs: Schema.Number,
  checkedFailures: Schema.Number,
  misses: Schema.Array(SelectionMiss),
});
export type SelectionView = typeof SelectionView.Type;

export const TestCacheView = Schema.Struct({
  jobs: Schema.Number,
  nothingRan: Schema.Number,
  reusedTargets: Schema.Number,
  ranTargets: Schema.Number,
  savedMs: Schema.Number,
  savedMsPerJob: Schema.Number,
});
export type TestCacheView = typeof TestCacheView.Type;

export const Insights = Schema.Struct({
  repository: Schema.String,
  jobs: Schema.Array(JobRow),
  split: Split,
  findings: Schema.Array(FindingView),
  latest: Schema.NullOr(CiReport),
  selection: Schema.NullOr(SelectionView),
  testCache: Schema.optional(Schema.NullOr(TestCacheView)),
  crashes: Schema.optional(Schema.Array(CrashGroup)),
  typecheck: Schema.optional(Schema.NullOr(TypecheckView)),
  modules: Schema.optional(Schema.NullOr(ModulesView)),
  environment: Schema.optional(Schema.NullOr(EnvironmentView)),
});
export type Insights = typeof Insights.Type;

export const CrashView = Schema.Struct({
  repository: Schema.String,
  reportId: Schema.Number,
  index: Schema.Number,
  job: CiReport.fields.job,
  crash: Crash,
});
export type CrashView = typeof CrashView.Type;
