import { Schema } from "effect";

// The timing warnings are on only in pull request builds, for the targets they change: the flags
// are part of the compilation cache key (Plan.ts in the client).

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

const median = (xs: ReadonlyArray<number>) => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

interface ReportLike {
  readonly job: { readonly runId: string; readonly pr: number | null };
  readonly finishedAt: number;
  readonly builds: ReadonlyArray<{
    readonly typecheck?: ReadonlyArray<TypecheckEntry> | undefined;
  }>;
}

const key = (e: {
  readonly file: string;
  readonly name: string;
  readonly nth?: number | undefined;
}) => `${e.file}\u0000${e.name}\u0000${e.nth ?? 0}`;

// Every entry of a report once: a test build repeats the build log of its build.
export const entriesOf = (r: ReportLike): Array<TypecheckEntry> => {
  const seen = new Map<string, TypecheckEntry>();
  for (const b of r.builds)
    for (const e of b.typecheck ?? []) {
      const k = `${e.file}:${e.line}:${e.column}:${e.kind}`;
      const had = seen.get(k);
      if (!had || e.ms > had.ms) seen.set(k, e);
    }
  return [...seen.values()];
};

export const typecheckView = (reports: ReadonlyArray<ReportLike>): TypecheckView | null => {
  const functions = new Map<
    string,
    {
      file: string;
      line: number;
      name: string;
      nth: number;
      target: string;
      times: Array<number>;
      unchanged: Array<number>;
    }
  >();
  const errors: Array<TypecheckView["errors"][number]> = [];
  let measuredJobs = 0;
  let errorJobs = 0;
  for (const r of reports) {
    const entries = entriesOf(r);
    if (entries.some((e) => e.kind !== "error")) measuredJobs++;
    const errs = entries.filter((e) => e.kind === "error");
    if (errs.length) errorJobs++;
    for (const e of errs)
      if (errors.length < 20)
        errors.push({
          file: e.file,
          line: e.line,
          target: e.target,
          runId: r.job.runId,
          pr: r.job.pr,
          at: r.finishedAt,
        });
    for (const e of entries) {
      if (e.kind !== "function") continue;
      const k = key(e);
      const f = functions.get(k) ?? {
        file: e.file,
        line: e.line,
        name: e.name,
        nth: e.nth ?? 0,
        target: e.target,
        times: [],
        unchanged: [],
      };
      f.times.push(e.ms);
      if (!e.changed) f.unchanged.push(e.ms);
      functions.set(k, f);
    }
  }
  if (measuredJobs === 0 && errorJobs === 0) return null;
  const all = [...functions.values()];
  return {
    measuredJobs,
    errorJobs,
    slowest: all
      .map((f) => ({
        file: f.file,
        line: f.line,
        name: f.name,
        target: f.target,
        ms: Math.round(median(f.times)),
        maxMs: Math.max(...f.times),
        jobs: f.times.length,
      }))
      .sort((a, b) => b.ms - a.ms)
      .slice(0, 30),
    errors,
    baselines: all
      .filter((f) => f.unchanged.length > 0)
      .map((f) => ({
        file: f.file,
        name: f.name,
        nth: f.nth,
        ms: Math.round(median(f.unchanged)),
        jobs: f.unchanged.length,
      }))
      .sort((a, b) => b.ms - a.ms)
      .slice(0, 500),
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
