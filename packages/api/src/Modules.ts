import { Schema } from "effect";

// Which module recompiles most and pulls others with it, and where it could split. Each compile job
// of a Swift module (a batch of its files, or one file) has a cache key that covers every source file
// of the module, so a change to any of them misses every job of the module.
// - From every job's build log: per target, cache misses and compile time (CiReport targets).
// - From pull request jobs: the Swift files they change (CiReport.changes).
// - From default-branch jobs: the structure of the biggest modules (CiReport.modules): folders that
//   could move into a package together with the module files they use.

const Name = Schema.String.check(Schema.isMaxLength(300));

export const SplitCandidate = Schema.Struct({
  // The folder the part starts from, relative to the checkout.
  folder: Name,
  // Every file the part needs to move: the folder's and the module files it references.
  files: Schema.Array(Name).check(Schema.isMaxLength(400)),
  fileCount: Schema.Int,
  lines: Schema.Int,
  pulledIn: Schema.Int,
  // The module's top-level folders that use the part (they would import the new package).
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

// The Swift files a pull request changes, relative to the checkout.
export const Changes = Schema.Struct({ swift: Schema.Array(Name).check(Schema.isMaxLength(500)) });

export const ModuleStat = Schema.Struct({
  target: Name,
  // Jobs that built it, and those in which it missed the cache.
  jobs: Schema.Int,
  missJobs: Schema.Int,
  // Pull requests in which it missed.
  prs: Schema.Int,
  // What a miss costs the build (median over the jobs it missed in): the wall time its Swift tasks
  // ran, or, in reports without it, its compile task time scaled by the build's compile parallelism.
  compileMs: Schema.Number,
  // Its compile time summed over the jobs in which it missed.
  totalMs: Schema.Number,
  // Targets that missed in the same jobs, with the share of its missing jobs they missed in too.
  pulls: Schema.Array(Schema.Struct({ target: Name, share: Schema.Number })),
});
export type ModuleStat = typeof ModuleStat.Type;

export const SplitAdvice = Schema.Struct({
  folder: Name,
  fileCount: Schema.Int,
  lines: Schema.Int,
  pulledIn: Schema.Int,
  usedBy: Schema.Array(Name),
  // Changes that touched the module but none of the part's files: each would have reused the part.
  spared: Schema.Int,
  sparedShare: Schema.Number,
  // Per spared change: the module's cost per miss times the part's share of its lines.
  saveMs: Schema.Number,
  files: Schema.Array(Name),
});
export type SplitAdvice = typeof SplitAdvice.Type;

export const ModuleAdvice = Schema.Struct({
  target: Name,
  root: Name,
  fileCount: Schema.Int,
  lines: Schema.Int,
  // Changes looked at (pull requests, or commits locally), and how many touched the module.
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

const median = (xs: ReadonlyArray<number>) => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

const rank = (a: SplitAdvice) => a.sparedShare * a.lines * ((a.fileCount - a.pulledIn) / Math.max(1, a.fileCount));

// The folders a part's files come from, two levels below the module's root, biggest first.
export const partFolders = (root: string, files: ReadonlyArray<string>) => {
  const counts = new Map<string, number>();
  for (const f of files) {
    const rel = root && f.startsWith(`${root}/`) ? f.slice(root.length + 1) : f;
    const parts = rel.split("/");
    const key = parts.length > 2 ? parts.slice(0, 2).join("/") : parts.length === 2 ? parts[0]! : rel;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1]).map(([folder, files]) => ({ folder, files }));
};

// Splits of one module against a list of changes (each the files it touched). Ranked by the time
// they would have saved over those changes; a part whose files a better one already holds is left out.
export const adviseSplits = (structure: ModuleStructure, changes: ReadonlyArray<ReadonlyArray<string>>, compileMs: number | null): ModuleAdvice => {
  const prefix = structure.root ? `${structure.root}/` : "";
  const touchedModule = changes.filter((c) => c.some((f) => f.startsWith(prefix) && f.endsWith(".swift")));
  const ranked = structure.candidates
    .map((c): SplitAdvice => {
      const part = new Set(c.files);
      // A change that touches the module (outside the part) and nothing in the part.
      const spared = touchedModule.filter((ch) => !ch.some((f) => part.has(f)) && ch.some((f) => f.startsWith(prefix) && !part.has(f))).length;
      const saveMs = compileMs !== null && structure.lines > 0 ? Math.round(compileMs * (c.lines / structure.lines)) : 0;
      return {
        folder: c.folder,
        fileCount: c.fileCount,
        lines: c.lines,
        pulledIn: c.pulledIn,
        usedBy: c.usedBy,
        spared,
        sparedShare: touchedModule.length ? spared / touchedModule.length : 0,
        saveMs,
        files: c.files,
      };
    })
    .filter((a) => a.spared > 0)
    // A part mostly made of its own folder is a clean cut; one that drags half the module's model
    // along is the same advice for a different folder. Ranked by lines spared, weighted by that.
    .sort((a, b) => rank(b) - rank(a));
  const chosen: Array<SplitAdvice> = [];
  for (const a of ranked) {
    const mine = new Set(a.files);
    // Mostly the same files as one already chosen: the same advice.
    if (chosen.some((c) => c.files.filter((f) => mine.has(f)).length >= 0.6 * Math.min(c.files.length, mine.size))) continue;
    chosen.push(a);
    if (chosen.length === 3) break;
  }
  return {
    target: structure.target,
    root: structure.root,
    fileCount: structure.fileCount,
    lines: structure.lines,
    changes: changes.length,
    touched: touchedModule.length,
    compileMs,
    splits: chosen,
  };
};

interface ReportLike {
  readonly job: { readonly pr: number | null; readonly event: string };
  readonly builds: ReadonlyArray<{
    readonly targets: ReadonlyArray<{ readonly name: string; readonly compileMs: number; readonly cacheHits: number; readonly cacheMisses: number; readonly swiftWallMs?: number | undefined }>;
    readonly categories: Readonly<Record<string, { readonly taskMs: number; readonly shareMs: number }>>;
  }>;
  readonly changes?: { readonly swift: ReadonlyArray<string> } | null | undefined;
  readonly modules?: ReadonlyArray<ModuleStructure> | null | undefined;
}

const parallelism = (r: ReportLike) => {
  const task = r.builds.reduce((a, b) => a + (b.categories.compile?.taskMs ?? 0), 0);
  const wall = r.builds.reduce((a, b) => a + (b.categories.compile?.shareMs ?? 0), 0);
  return task > 0 ? Math.min(1, wall / task) : 1;
};

// From a repository's recent reports (newest first).
export const modulesView = (reports: ReadonlyArray<ReportLike>): ModulesView | null => {
  const stats = new Map<string, { jobs: number; miss: Array<number>; prs: Set<number>; with: Map<string, number> }>();
  for (const r of reports) {
    const factor = parallelism(r);
    const per = new Map<string, { ms: number; misses: number }>();
    for (const b of r.builds)
      for (const t of b.targets) {
        const e = per.get(t.name) ?? { ms: 0, misses: 0 };
        // A module's compile jobs (one per batch of files) run side by side, so their task time adds
        // up to more than the build waits for.
        e.ms += t.swiftWallMs ?? t.compileMs * factor;
        e.misses += t.cacheMisses;
        per.set(t.name, e);
      }
    const missing = [...per].filter(([, e]) => e.misses > 0).map(([n]) => n);
    for (const [name, e] of per) {
      const s = stats.get(name) ?? { jobs: 0, miss: [], prs: new Set<number>(), with: new Map<string, number>() };
      s.jobs++;
      if (e.misses > 0) {
        s.miss.push(e.ms);
        if (r.job.pr !== null) s.prs.add(r.job.pr);
        for (const o of missing) if (o !== name) s.with.set(o, (s.with.get(o) ?? 0) + 1);
      }
      stats.set(name, s);
    }
  }
  if (stats.size === 0) return null;
  const modules = [...stats]
    .filter(([, s]) => s.miss.length > 0)
    .map(([target, s]): ModuleStat => ({
      target,
      jobs: s.jobs,
      missJobs: s.miss.length,
      prs: s.prs.size,
      compileMs: Math.round(median(s.miss)),
      totalMs: Math.round(s.miss.reduce((a, b) => a + b, 0)),
      pulls: [...s.with]
        .map(([t, n]) => ({ target: t, share: n / s.miss.length }))
        .filter((p) => p.share >= 0.5)
        .sort((a, b) => b.share - a.share)
        .slice(0, 8),
    }))
    .sort((a, b) => b.totalMs - a.totalMs)
    .slice(0, 15);
  // Pull requests' changes, one entry per pull request (its newest job).
  const byPr = new Map<number, ReadonlyArray<string>>();
  for (const r of reports) if (r.job.pr !== null && r.changes && !byPr.has(r.job.pr)) byPr.set(r.job.pr, r.changes.swift);
  const structures = reports.find((r) => r.modules && r.modules.length > 0)?.modules ?? [];
  const advice = structures
    .map((s) => adviseSplits(s, [...byPr.values()], modules.find((m) => m.target === s.target)?.compileMs ?? null))
    .filter((a) => a.splits.length > 0)
    .sort((a, b) => (b.compileMs ?? 0) * b.touched - (a.compileMs ?? 0) * a.touched);
  return { modules, advice };
};
