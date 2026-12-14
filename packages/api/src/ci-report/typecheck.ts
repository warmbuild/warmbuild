import { Schema } from "effect";

// The timing warnings are on only in pull request builds, for the targets they change: the flags
// are part of the compilation cache key (packages/cli/typecheck/src/plan.ts).

export const TypecheckKind = Schema.Literals(["function", "expression", "error"]);
export type TypecheckKind = typeof TypecheckKind.Type;

const Name = Schema.String.check(Schema.isMaxLength(300));

export const TypecheckEntry = Schema.Struct({
  file: Name,
  line: Schema.Int,
  column: Schema.Int,
  kind: TypecheckKind,
  name: Name,
  ms: Schema.Number,
  target: Name,
  nth: Schema.optional(Schema.Int),
  changed: Schema.optional(Schema.Boolean),
  added: Schema.optional(Schema.Boolean),
});
export type TypecheckEntry = typeof TypecheckEntry.Type;

export const TypecheckRun = Schema.Struct({
  thresholdMs: Schema.Number,
  warnMs: Schema.Number,
  targets: Schema.Array(Name).check(Schema.isMaxLength(200)),
  off: Schema.NullOr(Name),
  base: Schema.NullOr(Name),
  skipped: Schema.optional(
    Schema.Array(Schema.Struct({ target: Name, files: Schema.Int })).check(Schema.isMaxLength(50)),
  ),
});
export type TypecheckRun = typeof TypecheckRun.Type;

export const MAX_TYPECHECK_ENTRIES = 100;

export const TypecheckBaseline = Schema.Struct({
  file: Name,
  name: Name,
  nth: Schema.optional(Schema.Int),
  ms: Schema.Number,
  jobs: Schema.Int,
});
export type TypecheckBaseline = typeof TypecheckBaseline.Type;

export const TypecheckView = Schema.Struct({
  measuredJobs: Schema.Int,
  errorJobs: Schema.Int,
  slowest: Schema.Array(
    Schema.Struct({
      file: Name,
      line: Schema.Int,
      name: Name,
      target: Name,
      ms: Schema.Number,
      maxMs: Schema.Number,
      jobs: Schema.Int,
    }),
  ),
  errors: Schema.Array(
    Schema.Struct({
      file: Name,
      line: Schema.Int,
      target: Name,
      runId: Name,
      pr: Schema.NullOr(Schema.Int),
      at: Schema.Number,
    }),
  ),
  baselines: Schema.Array(TypecheckBaseline),
});
export type TypecheckView = typeof TypecheckView.Type;

const MAX_ERRORS = 20;
const MAX_SLOWEST = 30;
const MAX_BASELINES = 500;

const median = (values: ReadonlyArray<number>) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

interface ReportLike {
  readonly job: { readonly runId: string; readonly pr: number | null };
  readonly finishedAt: number;
  readonly builds: ReadonlyArray<{
    readonly typecheck?: ReadonlyArray<TypecheckEntry> | undefined;
  }>;
}

const key = (entry: {
  readonly file: string;
  readonly name: string;
  readonly nth?: number | undefined;
}) => `${entry.file}\u0000${entry.name}\u0000${entry.nth ?? 0}`;

export const entriesOf = (report: ReportLike): Array<TypecheckEntry> => {
  const seen = new Map<string, TypecheckEntry>();
  const entries = report.builds.flatMap((build) => build.typecheck ?? []);
  for (const entry of entries) {
    const place = `${entry.file}:${entry.line}:${entry.column}:${entry.kind}`;
    const had = seen.get(place);
    if (!had || entry.ms > had.ms) seen.set(place, entry);
  }
  return [...seen.values()];
};

interface FunctionTimes {
  file: string;
  line: number;
  name: string;
  nth: number;
  target: string;
  times: Array<number>;
  unchanged: Array<number>;
}

type ErrorRow = TypecheckView["errors"][number];

interface TypecheckTally {
  readonly functions: Map<string, FunctionTimes>;
  readonly errors: Array<ErrorRow>;
  measuredJobs: number;
  errorJobs: number;
}

const errorRow = (report: ReportLike, entry: TypecheckEntry): ErrorRow => ({
  file: entry.file,
  line: entry.line,
  target: entry.target,
  runId: report.job.runId,
  pr: report.job.pr,
  at: report.finishedAt,
});

const emptyFunctionTimes = (entry: TypecheckEntry): FunctionTimes => ({
  file: entry.file,
  line: entry.line,
  name: entry.name,
  nth: entry.nth ?? 0,
  target: entry.target,
  times: [],
  unchanged: [],
});

const recordFunction = (functions: Map<string, FunctionTimes>, entry: TypecheckEntry) => {
  const functionKey = key(entry);
  const times = functions.get(functionKey) ?? emptyFunctionTimes(entry);
  times.times.push(entry.ms);
  if (!entry.changed) times.unchanged.push(entry.ms);
  functions.set(functionKey, times);
};

const tallyReport = (tally: TypecheckTally, report: ReportLike) => {
  const entries = entriesOf(report);
  const errors = entries.filter((entry) => entry.kind === "error");
  if (entries.some((entry) => entry.kind !== "error")) tally.measuredJobs++;
  if (errors.length) tally.errorJobs++;
  const room = MAX_ERRORS - tally.errors.length;
  const rows = errors.slice(0, room).map((entry) => errorRow(report, entry));
  tally.errors.push(...rows);
  const functions = entries.filter((entry) => entry.kind === "function");
  for (const entry of functions) recordFunction(tally.functions, entry);
};

const slowestFunctions = (all: ReadonlyArray<FunctionTimes>) =>
  all
    .map((times) => ({
      file: times.file,
      line: times.line,
      name: times.name,
      target: times.target,
      ms: Math.round(median(times.times)),
      maxMs: Math.max(...times.times),
      jobs: times.times.length,
    }))
    .sort((a, b) => b.ms - a.ms)
    .slice(0, MAX_SLOWEST);

const functionBaselines = (all: ReadonlyArray<FunctionTimes>) =>
  all
    .filter((times) => times.unchanged.length > 0)
    .map((times) => ({
      file: times.file,
      name: times.name,
      nth: times.nth,
      ms: Math.round(median(times.unchanged)),
      jobs: times.unchanged.length,
    }))
    .sort((a, b) => b.ms - a.ms)
    .slice(0, MAX_BASELINES);

export const typecheckView = (reports: ReadonlyArray<ReportLike>): TypecheckView | null => {
  const tally: TypecheckTally = { functions: new Map(), errors: [], measuredJobs: 0, errorJobs: 0 };
  for (const report of reports) tallyReport(tally, report);
  if (tally.measuredJobs === 0 && tally.errorJobs === 0) return null;
  const all = [...tally.functions.values()];
  return {
    measuredJobs: tally.measuredJobs,
    errorJobs: tally.errorJobs,
    slowest: slowestFunctions(all),
    errors: tally.errors,
    baselines: functionBaselines(all),
  };
};

export interface TypecheckDiffRow {
  readonly entry: TypecheckEntry;
  readonly baselineMs: number | null;
  readonly addedMs: number | null;
}

export interface TypecheckDiff {
  readonly rows: ReadonlyArray<TypecheckDiffRow>;
  readonly changedMs: number;
  readonly addedMs: number;
  readonly unknown: number;
  readonly errors: ReadonlyArray<TypecheckEntry>;
}

export const typecheckDiff = (
  report: ReportLike,
  baselines: ReadonlyArray<TypecheckBaseline>,
): TypecheckDiff => {
  const base = new Map(baselines.map((b) => [key(b), b.ms]));
  const entries = entriesOf(report);
  const rows = entries
    .filter((e) => e.kind === "function")
    .map((entry): TypecheckDiffRow => {
      const baselineMs = base.get(key(entry)) ?? null;
      const addedMs = !entry.changed
        ? null
        : entry.added
          ? entry.ms
          : baselineMs !== null
            ? entry.ms - baselineMs
            : null;
      return { entry, baselineMs, addedMs };
    })
    .sort((a, b) => b.entry.ms - a.entry.ms);
  const changed = rows.filter((r) => r.entry.changed);
  return {
    rows,
    changedMs: changed.reduce((a, r) => a + r.entry.ms, 0),
    addedMs: changed.reduce((a, r) => a + Math.max(0, r.addedMs ?? 0), 0),
    unknown: changed.filter((r) => r.addedMs === null).length,
    errors: entries.filter((e) => e.kind === "error"),
  };
};
