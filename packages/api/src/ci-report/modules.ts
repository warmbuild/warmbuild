import { Schema } from "effect";
import { adviseSplits } from "./module-splits.ts";

const Name = Schema.String.check(Schema.isMaxLength(300));

export const SplitCandidate = Schema.Struct({
  folder: Name,
  files: Schema.Array(Name).check(Schema.isMaxLength(400)),
  fileCount: Schema.Int,
  lines: Schema.Int,
  pulledIn: Schema.Int,
  usedBy: Schema.Array(Name).check(Schema.isMaxLength(20)),
});
export type SplitCandidate = typeof SplitCandidate.Type;

export const ModuleStructure = Schema.Struct({
  target: Name,
  root: Name,
  fileCount: Schema.Int,
  lines: Schema.Int,
  candidates: Schema.Array(SplitCandidate).check(Schema.isMaxLength(20)),
});
export type ModuleStructure = typeof ModuleStructure.Type;

export const Changes = Schema.Struct({ swift: Schema.Array(Name).check(Schema.isMaxLength(500)) });

export const ModuleStat = Schema.Struct({
  target: Name,
  jobs: Schema.Int,
  missJobs: Schema.Int,
  prs: Schema.Int,
  compileMs: Schema.Number,
  totalMs: Schema.Number,
  pulls: Schema.Array(Schema.Struct({ target: Name, share: Schema.Number })),
});
export type ModuleStat = typeof ModuleStat.Type;

export const SplitAdvice = Schema.Struct({
  folder: Name,
  fileCount: Schema.Int,
  lines: Schema.Int,
  pulledIn: Schema.Int,
  usedBy: Schema.Array(Name),
  spared: Schema.Int,
  sparedShare: Schema.Number,
  saveMs: Schema.Number,
  files: Schema.Array(Name),
});
export type SplitAdvice = typeof SplitAdvice.Type;

export const ModuleAdvice = Schema.Struct({
  target: Name,
  root: Name,
  fileCount: Schema.Int,
  lines: Schema.Int,
  changes: Schema.Int,
  touched: Schema.Int,
  compileMs: Schema.NullOr(Schema.Number),
  splits: Schema.Array(SplitAdvice),
});
export type ModuleAdvice = typeof ModuleAdvice.Type;

export const ModulesView = Schema.Struct({
  modules: Schema.Array(ModuleStat),
  advice: Schema.Array(ModuleAdvice),
});
export type ModulesView = typeof ModulesView.Type;

export { adviseSplits, partFolders } from "./module-splits.ts";

// A module pulls another in when both miss the cache in at least half of its missing jobs.
const MIN_PULL_SHARE = 0.5;
const MAX_PULLS = 8;
const MAX_MODULES = 15;

const median = (values: ReadonlyArray<number>) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

interface ReportLike {
  readonly job: { readonly pr: number | null; readonly event: string };
  readonly builds: ReadonlyArray<{
    readonly targets: ReadonlyArray<{
      readonly name: string;
      readonly compileMs: number;
      readonly cacheHits: number;
      readonly cacheMisses: number;
      readonly swiftWallMs?: number | undefined;
    }>;
    readonly categories: Readonly<
      Record<string, { readonly taskMs: number; readonly shareMs: number }>
    >;
  }>;
  readonly changes?: { readonly swift: ReadonlyArray<string> } | null | undefined;
  readonly modules?: ReadonlyArray<ModuleStructure> | null | undefined;
}

interface TargetCompile {
  ms: number;
  misses: number;
}

interface ModuleTally {
  jobs: number;
  miss: Array<number>;
  prs: Set<number>;
  with: Map<string, number>;
}

interface TargetMiss {
  readonly name: string;
  readonly ms: number;
  readonly pr: number | null;
  readonly missing: ReadonlyArray<string>;
}

const parallelism = (report: ReportLike) => {
  const compiles = report.builds.map((build) => build.categories.compile);
  const task = compiles.reduce((sum, compile) => sum + (compile?.taskMs ?? 0), 0);
  const wall = compiles.reduce((sum, compile) => sum + (compile?.shareMs ?? 0), 0);
  return task > 0 ? Math.min(1, wall / task) : 1;
};

const compileByTarget = (report: ReportLike) => {
  const factor = parallelism(report);
  const perTarget = new Map<string, TargetCompile>();
  const targets = report.builds.flatMap((build) => build.targets);
  for (const target of targets) {
    const compile = perTarget.get(target.name) ?? { ms: 0, misses: 0 };
    // A module's compile jobs (one per batch of files) run side by side, so their task time adds
    // up to more than the build waits for.
    compile.ms += target.swiftWallMs ?? target.compileMs * factor;
    compile.misses += target.cacheMisses;
    perTarget.set(target.name, compile);
  }
  return perTarget;
};

const emptyTally = (): ModuleTally => ({
  jobs: 0,
  miss: [],
  prs: new Set<number>(),
  with: new Map<string, number>(),
});

const recordMiss = (tally: ModuleTally, miss: TargetMiss) => {
  tally.miss.push(miss.ms);
  if (miss.pr !== null) tally.prs.add(miss.pr);
  const others = miss.missing.filter((other) => other !== miss.name);
  for (const other of others) {
    tally.with.set(other, (tally.with.get(other) ?? 0) + 1);
  }
};

const tallyReport = (stats: Map<string, ModuleTally>, report: ReportLike) => {
  const perTarget = compileByTarget(report);
  const missing = [...perTarget].filter(([, compile]) => compile.misses > 0).map(([name]) => name);
  const pr = report.job.pr;
  for (const [name, compile] of perTarget) {
    const tally = stats.get(name) ?? emptyTally();
    tally.jobs++;
    if (compile.misses > 0) recordMiss(tally, { name, ms: compile.ms, pr, missing });
    stats.set(name, tally);
  }
};

const tallyModules = (reports: ReadonlyArray<ReportLike>) => {
  const stats = new Map<string, ModuleTally>();
  for (const report of reports) tallyReport(stats, report);
  return stats;
};

const pullsOf = (tally: ModuleTally) =>
  [...tally.with]
    .map(([target, count]) => ({ target, share: count / tally.miss.length }))
    .filter((pull) => pull.share >= MIN_PULL_SHARE)
    .sort((a, b) => b.share - a.share)
    .slice(0, MAX_PULLS);

const moduleStat = ([target, tally]: [string, ModuleTally]): ModuleStat => ({
  target,
  jobs: tally.jobs,
  missJobs: tally.miss.length,
  prs: tally.prs.size,
  compileMs: Math.round(median(tally.miss)),
  totalMs: Math.round(tally.miss.reduce((sum, ms) => sum + ms, 0)),
  pulls: pullsOf(tally),
});

const changesByPr = (reports: ReadonlyArray<ReportLike>) => {
  const byPr = new Map<number, ReadonlyArray<string>>();
  for (const report of reports) {
    const pr = report.job.pr;
    const firstOfPr = pr !== null && !byPr.has(pr);
    if (firstOfPr && report.changes) byPr.set(pr, report.changes.swift);
  }
  return byPr;
};

const moduleAdvice = (reports: ReadonlyArray<ReportLike>, modules: ReadonlyArray<ModuleStat>) => {
  const changes = [...changesByPr(reports).values()];
  const structures = reports.find((report) => report.modules?.length)?.modules ?? [];
  const compileMsOf = (target: string) =>
    modules.find((stat) => stat.target === target)?.compileMs ?? null;
  return structures
    .map((structure) => adviseSplits(structure, changes, compileMsOf(structure.target)))
    .filter((advice) => advice.splits.length > 0)
    .sort((a, b) => (b.compileMs ?? 0) * b.touched - (a.compileMs ?? 0) * a.touched);
};

export const modulesView = (reports: ReadonlyArray<ReportLike>): ModulesView | null => {
  const stats = tallyModules(reports);
  if (stats.size === 0) return null;
  const modules = [...stats]
    .filter(([, tally]) => tally.miss.length > 0)
    .map(moduleStat)
    .sort((a, b) => b.totalMs - a.totalMs)
    .slice(0, MAX_MODULES);
  return { modules, advice: moduleAdvice(reports, modules) };
};
