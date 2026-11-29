import type { CiReport, CompilerCrash } from "./CiReport.ts";
import { crashGroups, withoutCrashTexts } from "./Crashes.ts";
import { selectionSummary } from "./SelectionInsights.ts";
import { testCacheSummary } from "./TestCacheInsights.ts";
import { entriesOf, typecheckView } from "./Typecheck.ts";
import { modulesView, partFolders } from "./Modules.ts";
import { environmentView } from "./Environment.ts";
import { groupReasons, jobCacheability } from "./Cacheability.ts";

// What to fix in a repository's CI, from its recent reports (newest first). Estimates are per build
// and deliberately conservative: each says what it assumes.

export const SplitKeys = ["compile", "cache", "assets", "link", "scripts", "other", "tests", "waiting", "outside"] as const;
export type SplitKey = (typeof SplitKeys)[number];
export type TimeSplit = Record<SplitKey, number>;

export interface Finding {
  readonly kind: "assets" | "cache-misses" | "slow-module" | "slow-tests" | "flaky-tests" | "simulator-wait" | "test-teardown" | "stat-cache" | "slow-typecheck" | "typecheck-errors" | "module-split" | "uncacheable" | "package-fetch" | "compiler-crash";
  readonly title: string;
  readonly detail: string;
  readonly fix: string;
  // Estimated time saved per build, when it can be estimated.
  readonly saveMs: number | null;
  readonly items: ReadonlyArray<{ readonly name: string; readonly value: string }>;
}

const sum = (xs: ReadonlyArray<number>) => xs.reduce((a, b) => a + b, 0);
export const median = (xs: ReadonlyArray<number>) => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};

export const seconds = (ms: number) => {
  const s = ms / 1000;
  if (s < 90) return `${s < 10 ? s.toFixed(1) : Math.round(s)} s`;
  return `${(s / 60).toFixed(s < 600 ? 1 : 0)} min`;
};
const mb = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// Where one job's time went. Build kinds come from the build logs (time several kinds share is
// split between them); `outside` is the rest of the job: checkout, dependencies, other steps.
export const timeSplit = (r: CiReport): TimeSplit => {
  const split = Object.fromEntries(SplitKeys.map((k) => [k, 0])) as TimeSplit;
  for (const b of r.builds) for (const [k, v] of Object.entries(b.categories)) if (k in split) split[k as SplitKey] += v.shareMs;
  for (const t of r.tests) {
    split.tests += t.testMs;
    split.waiting += t.waitMs + t.afterMs;
  }
  const inside = sum(r.builds.map((b) => b.wallMs)) + sum(r.tests.map((t) => t.wallMs));
  split.outside = Math.max(0, r.finishedAt - r.startedAt - inside);
  return split;
};

const warm = (r: CiReport) => {
  const hits = sum(r.builds.map((b) => b.cacheHits));
  const misses = sum(r.builds.map((b) => b.cacheMisses));
  return hits + misses > 0 && hits / (hits + misses) >= 0.5;
};

const compileParallelism = (r: CiReport) => {
  const task = sum(r.builds.map((b) => b.categories.compile?.taskMs ?? 0));
  const wall = sum(r.builds.map((b) => b.categories.compile?.shareMs ?? 0));
  return task > 0 ? Math.min(1, wall / task) : 1;
};

const assets = (reports: ReadonlyArray<CiReport>): Array<Finding> => {
  const latest = reports.find((r) => r.catalogs.length > 0) ?? reports[0]!;
  const images = sum(latest.catalogs.map((c) => c.images));
  const vector = sum(latest.catalogs.map((c) => c.vectorPreserved));
  const sole = median(reports.map((r) => sum(r.builds.map((b) => b.categories.assets?.soleMs ?? 0))));
  const task = median(reports.map((r) => sum(r.builds.map((b) => b.categories.assets?.taskMs ?? 0))));
  const car = Math.max(0, ...latest.cars.map((c) => c.bytes));
  if (vector === 0 && sole < 30_000 && car < 20e6) return [];
  const save = vector > 0 && images > 0 ? sole * (vector / images) : null;
  if (vector > 0 && (save ?? 0) < 5_000 && car < 20e6) return [];
  const heavy = [...latest.catalogs].sort((a, b) => b.vectorPreserved - a.vectorPreserved || b.bytes - a.bytes).slice(0, 5);
  return [
    {
      kind: "assets",
      title: vector > 0 ? `${plural(vector, "vector image")} with Preserve Vector Data slow the asset catalogs` : "Asset catalogs hold up the build",
      detail:
        `Asset catalog tasks take ${seconds(task)} of task time per build; for ${seconds(sole)} nothing else runs.` +
        (vector > 0 ? ` ${vector} of ${images} images are SVG or PDF with Preserve Vector Data, which actool renders at every size and scale.` : "") +
        (car > 0 ? ` The largest Assets.car is ${mb(car)}.` : ""),
      fix:
        vector > 0
          ? "Turn off Preserve Vector Data where the image is only shown at one size, or ship those images as PNG (or text, e.g. emoji flags). The saving assumes asset time scales with the share of vector images."
          : "Move rarely changing images into a separate catalog or a resource bundle so they are not recompiled with every change.",
      saveMs: save === null ? null : Math.round(save),
      items: heavy.map((c) => ({ name: c.path, value: `${c.images} images, ${c.vectorPreserved} vector-preserved, ${mb(c.bytes)}` })),
    },
  ];
};

// A target that recompiles is worth naming alone from this much time per build.
const TARGET_MISS_SAVE_MS = 10_000;
// A smaller one counts from this much, when it keeps missing: several of them add up.
const SMALL_TARGET_MISS_SAVE_MS = 1_000;
// "Keeps missing" is this many warm builds, and this share of them.
const MIN_REPEATED_MISS_BUILDS = 3;
const MIN_REPEATED_MISS_SHARE = 0.6;
// Below this share of misses a target mostly hits, and its misses are ordinary changes.
const MIN_TARGET_MISS_RATE = 0.3;
const MAX_MISSING_TARGETS = 8;

interface TargetMisses {
  readonly name: string;
  // Median time per build its misses cost.
  readonly save: number;
  readonly rate: number;
  // Warm builds in which it missed at all.
  readonly missedBuilds: number;
}

const targetMissStats = (warmReports: ReadonlyArray<CiReport>): Array<TargetMisses> => {
  const byTarget = new Map<
    string,
    { perBuild: Array<number>; misses: number; tasks: number; missedBuilds: number }
  >();
  for (const r of warmReports) {
    const factor = compileParallelism(r);
    const cost = new Map<string, number>();
    const missed = new Set<string>();
    for (const b of r.builds) {
      for (const t of b.targets) {
        const entry =
          byTarget.get(t.name) ?? { perBuild: [], misses: 0, tasks: 0, missedBuilds: 0 };
        entry.misses += t.cacheMisses;
        entry.tasks += t.cacheHits + t.cacheMisses;
        byTarget.set(t.name, entry);
        const cached = t.cacheHits + t.cacheMisses;
        if (cached === 0) continue;
        const targetCost = t.compileMs * (t.cacheMisses / cached) * factor;
        cost.set(t.name, (cost.get(t.name) ?? 0) + targetCost);
        if (t.cacheMisses > 0) missed.add(t.name);
      }
    }
    for (const [name, entry] of byTarget) {
      entry.perBuild.push(cost.get(name) ?? 0);
      if (missed.has(name)) entry.missedBuilds++;
    }
  }
  return [...byTarget].map(([name, entry]) => ({
    name,
    save: median(entry.perBuild),
    rate: entry.tasks > 0 ? entry.misses / entry.tasks : 0,
    missedBuilds: entry.missedBuilds,
  }));
};

// The targets to name: each one that costs enough alone, and the smaller ones that miss build
// after build, once together they cost as much as one large target.
const targetsThatKeepMissing = (stats: ReadonlyArray<TargetMisses>, warmBuilds: number) => {
  const missing = stats.filter((target) => target.rate >= MIN_TARGET_MISS_RATE);
  const large = missing.filter((target) => target.save >= TARGET_MISS_SAVE_MS);
  const repeated = missing.filter(
    (target) =>
      target.save >= SMALL_TARGET_MISS_SAVE_MS &&
      target.save < TARGET_MISS_SAVE_MS &&
      target.missedBuilds >= MIN_REPEATED_MISS_BUILDS &&
      target.missedBuilds >= warmBuilds * MIN_REPEATED_MISS_SHARE,
  );
  const repeatedAddUp = sum(repeated.map((target) => target.save)) >= TARGET_MISS_SAVE_MS;
  const named = large.length > 0 || repeatedAddUp ? [...large, ...repeated] : [];
  return named.sort((a, b) => b.save - a.save).slice(0, MAX_MISSING_TARGETS);
};

const targetMisses = (reports: ReadonlyArray<CiReport>): Array<Finding> => {
  const warmReports = reports.filter(warm);
  if (warmReports.length === 0) return [];
  const worst = targetsThatKeepMissing(targetMissStats(warmReports), warmReports.length);
  if (worst.length === 0) return [];
  return [
    {
      kind: "cache-misses",
      title: `${plural(worst.length, "target")} miss the cache in builds that otherwise hit`,
      detail: `Across ${plural(warmReports.length, "warm build")}, these targets recompile while the rest come from the cache.`,
      fix:
        "Something these targets compile changes on every build: a source generated by a Run " +
        "Script phase, a scheme pre-action or a build plugin, a build number or date stamped " +
        "into code, or a build setting with a per-run value. A target that imports one of them " +
        "recompiles with it, so start with the one the others depend on. Keep generated inputs " +
        "stable (no timestamps, no random values), or move them into a small target of their own.",
      saveMs: Math.round(sum(worst.map((w) => w.save))),
      items: worst.map((w) => ({ name: w.name, value: `${Math.round(w.rate * 100)}% misses, about ${seconds(w.save)} per build` })),
    },
  ];
};

const slowModules = (reports: ReadonlyArray<CiReport>): Array<Finding> => {
  const per = new Map<string, Array<number>>();
  for (const r of reports) {
    const factor = compileParallelism(r);
    const totals = new Map<string, number>();
    for (const b of r.builds) for (const t of b.targets) totals.set(t.name, (totals.get(t.name) ?? 0) + t.compileMs * factor);
    for (const [name, ms] of totals) per.set(name, [...(per.get(name) ?? []), ms]);
  }
  const top = [...per]
    .map(([name, xs]) => ({ name, ms: median(xs) }))
    .filter((t) => t.ms >= 60_000)
    .sort((a, b) => b.ms - a.ms)
    .slice(0, 5);
  if (top.length === 0) return [];
  return [
    {
      kind: "slow-module",
      title: `${top[0]!.name} is the slowest module to compile`,
      detail: `Compiling it takes about ${seconds(top[0]!.ms)} of the build when it misses the cache (its task time, scaled by how parallel the build's compilation is).`,
      fix: "Split the module so its parts compile in parallel and a change recompiles less; or keep it out of the change path so it comes from the cache. The saving assumes a split in two halves its compile time.",
      saveMs: Math.round(top[0]!.ms / 2),
      items: top.map((t) => ({ name: t.name, value: seconds(t.ms) })),
    },
  ];
};

const casesOf = (r: CiReport) => r.tests.flatMap((t) => t.cases);

const slowTests = (reports: ReadonlyArray<CiReport>): Array<Finding> => {
  const per = new Map<string, Array<number>>();
  for (const r of reports) for (const c of casesOf(r)) per.set(c.id, [...(per.get(c.id) ?? []), c.ms / Math.max(1, c.runs)]);
  const top = [...per]
    .map(([id, xs]) => ({ id, ms: median(xs) }))
    .filter((t) => t.ms >= 5_000)
    .sort((a, b) => b.ms - a.ms)
    .slice(0, 8);
  if (top.length === 0) return [];
  const total = sum(top.map((t) => t.ms));
  return [
    {
      kind: "slow-tests",
      title: `The ${plural(top.length, "slowest test")} take ${seconds(total)} per run`,
      detail: "Median time per run over the recent builds.",
      fix: "Look for fixed waits (sleep, long timeouts, waitForExistence with large timeouts), real network or disk work, and app launches a unit test could avoid. The saving assumes these tests get twice as fast.",
      saveMs: Math.round(total / 2),
      items: top.map((t) => ({ name: t.id, value: seconds(t.ms) })),
    },
  ];
};

const flakyTests = (reports: ReadonlyArray<CiReport>): Array<Finding> => {
  const stats = new Map<string, { flaky: number; failed: number; passed: number; retryMs: number }>();
  for (const r of reports) {
    for (const c of casesOf(r)) {
      const s = stats.get(c.id) ?? { flaky: 0, failed: 0, passed: 0, retryMs: 0 };
      if (c.failures > 0 && c.result === "Passed") {
        s.flaky++;
        s.retryMs += (c.ms / Math.max(1, c.runs)) * c.failures;
      } else if (c.result === "Failed") s.failed++;
      else if (c.result === "Passed") s.passed++;
      stats.set(c.id, s);
    }
  }
  const flaky = [...stats]
    .filter(([, s]) => s.flaky > 0 || (s.failed > 0 && s.passed > 0))
    .map(([id, s]) => ({ id, ...s }))
    .sort((a, b) => b.flaky + b.failed - (a.flaky + a.failed))
    .slice(0, 8);
  if (flaky.length === 0) return [];
  return [
    {
      kind: "flaky-tests",
      title: `${plural(flaky.length, "flaky test")}`,
      detail: `These tests failed and passed for the same code: on a retry in the same run, or across the last ${plural(reports.length, "build")}.`,
      fix: "Fix or quarantine them. Each flaky failure costs a retry at best and a rerun of the whole job at worst; the saving counts only the retries.",
      saveMs: Math.round(sum(flaky.map((f) => f.retryMs)) / reports.length),
      items: flaky.map((f) => ({ name: f.id, value: `${f.flaky} retried, ${f.failed} failed, ${f.passed} passed` })),
    },
  ];
};

const simulator = (reports: ReadonlyArray<CiReport>): Array<Finding> => {
  const runs = reports.flatMap((r) => r.tests.filter((t) => /Simulator/i.test(t.destination)));
  if (runs.length === 0) return [];
  const out: Array<Finding> = [];
  const wait = median(runs.map((t) => t.waitMs));
  if (wait >= 20_000) {
    out.push({
      kind: "simulator-wait",
      title: `Tests wait ${seconds(wait)} for the Simulator after the build`,
      detail: "Time from the end of the build to the first test: booting the Simulator, installing and launching the test runner.",
      fix: "Boot the Simulator in the background before the build starts (xcrun simctl boot <udid>, or xcrun simctl bootstatus <udid> -b &), so it is ready when the build ends. The saving assumes about 10 s remain for install and launch.",
      saveMs: Math.round(Math.max(0, wait - 10_000)),
      items: [...new Set(runs.map((t) => t.destination))].slice(0, 5).map((d) => ({ name: d, value: seconds(median(runs.filter((t) => t.destination === d).map((t) => t.waitMs))) })),
    });
  }
  const after = median(runs.map((t) => t.afterMs));
  if (after >= 30_000) {
    out.push({
      kind: "test-teardown",
      title: `xcodebuild spends ${seconds(after)} after the last test`,
      detail: "Time from the last test to the end of the test action: collecting diagnostics and logs, writing the result bundle, shutting down.",
      fix: "Pass -collect-test-diagnostics never to xcodebuild test unless you read those diagnostics (on a GitHub macOS runner it cut this from 129 s to 25 s). The saving assumes about 10 s remain to write the result bundle.",
      saveMs: Math.round(Math.max(0, after - 10_000)),
      items: [],
    });
  }
  return out;
};

const statCache = (reports: ReadonlyArray<CiReport>): Array<Finding> => {
  const ms = median(reports.map((r) => sum(r.builds.flatMap((b) => b.rules.filter((x) => x.rule === "ClangStatCache").map((x) => x.taskMs)))));
  if (ms < 10_000) return [];
  return [
    {
      kind: "stat-cache",
      title: `Every build first spends ${seconds(ms)} indexing the SDK`,
      detail: "Build stat cache (ClangStatCache) runs when DerivedData has no SDKStatCaches.noindex, as on every fresh runner.",
      fix: "Restore DerivedData/SDKStatCaches.noindex with actions/cache, keyed on the Xcode version.",
      saveMs: Math.round(ms),
      items: [],
    },
  ];
};

const typecheck = (reports: ReadonlyArray<CiReport>): Array<Finding> => {
  const view = typecheckView(reports);
  if (!view) return [];
  const out: Array<Finding> = [];
  if (view.errors.length > 0) {
    out.push({
      kind: "typecheck-errors",
      title: `The compiler gave up type-checking in ${plural(view.errorJobs, "recent job")}`,
      detail: "\"Unable to type-check this expression in reasonable time\" fails the build. The limit counts the type checker's work, so an expression that passes on one change can fail after a small edit nearby.",
      fix: "Split the expression into smaller ones with explicit types: annotate literals and closure results, move long chains of operators or modifiers into separate lets or helper views.",
      saveMs: null,
      items: view.errors.slice(0, 8).map((e) => ({ name: `${e.file}:${e.line}`, value: e.pr !== null ? `PR #${e.pr}` : `run ${e.runId}` })),
    });
  }
  const slow = view.slowest.filter((f) => f.ms >= 500);
  if (slow.length > 0) {
    // Each build that compiles one of these files pays its time once; files usually compile in
    // parallel, so the saving is the build's compile parallelism times what fixing them would leave out.
    const factor = median(reports.filter((r) => entriesOf(r).length > 0).map(compileParallelism));
    const save = slow.reduce((a, f) => a + Math.max(0, f.ms - 100), 0) * (factor || 1);
    out.push({
      kind: "slow-typecheck",
      title: `${plural(slow.length, "function")} take${slow.length === 1 ? "s" : ""} over half a second to type-check`,
      detail: `Timed in pull requests that changed their targets (${plural(view.measuredJobs, "job")}). Every build that recompiles these files spends this time before it can generate code.`,
      fix: "Give the type checker less to infer: types on literals and closures, shorter operator chains, smaller result-builder bodies (split a long SwiftUI body into subviews). The saving assumes each gets down to 100 ms, scaled by how parallel compilation is, for builds that recompile them.",
      saveMs: Math.round(save),
      items: slow.slice(0, 8).map((f) => ({ name: `${f.file}:${f.line} ${f.name}`, value: `${seconds(f.ms)}${f.jobs > 1 ? ` (median of ${f.jobs})` : ""}` })),
    });
  }
  return out;
};

const moduleSplit = (reports: ReadonlyArray<CiReport>): Array<Finding> => {
  const view = modulesView(reports);
  const a = view?.advice[0];
  const best = a?.splits[0];
  if (!view || !a || !best || a.compileMs === null) return [];
  const stat = view.modules.find((m) => m.target === a.target);
  // Per job: the saving on a pull request that touches the module but not the part, times how often
  // that happens among the pull requests looked at.
  const perJob = a.changes > 0 ? best.saveMs * (best.spared / a.changes) : 0;
  if (perJob < 2_000) return [];
  const from = partFolders(a.root, best.files).slice(0, 4).map((f) => `${f.folder} (${f.files})`).join(", ");
  return [
    {
      kind: "module-split",
      title: `${a.target} recompiles in full on ${plural(a.touched, "pull request")} out of ${a.changes}`,
      detail:
        `A change to any of its ${a.fileCount} files misses the cache for every compile job of it, all ${a.lines.toLocaleString("en")} lines (each job's key covers every file of the module; about ${seconds(a.compileMs)} of build time per miss` +
        (stat ? `; it missed in ${stat.missJobs} of ${stat.jobs} jobs${stat.pulls.length ? `, and ${stat.pulls.slice(0, 3).map((p) => p.target).join(", ")} recompiled with it` : ""}` : "") +
        `). ${best.fileCount} of its files (${from}) need nothing else from it, and ${best.spared} of those ${a.touched} pull requests changed none of them.`,
      fix: `Move ${best.folder}${best.pulledIn ? " and the files it uses" : ""} into a Swift package that ${a.target} imports. The saving assumes the module's compile time scales with its lines and counts only pull requests that would not touch the package.`,
      saveMs: Math.round(perJob),
      items: a.splits.map((x) => ({ name: x.folder, value: `${x.fileCount} files, ~${seconds(x.saveMs)} on ${Math.round(x.sparedShare * 100)}% of the PRs that touch ${a.target}` })),
    },
  ];
};

// Compile tasks of the newest job that ran without the cache, by reason. The saving: their compile
// time, scaled by the build's parallelism, at the hit rate the job's cacheable tasks had.
const uncacheable = (reports: ReadonlyArray<CiReport>): Array<Finding> => {
  const r = reports.find((x) => x.builds.some((b) => b.cacheability));
  if (!r) return [];
  const job = jobCacheability(r.builds)!;
  const total = job.cacheable + job.uncacheable;
  const scripts = reports.filter((x) => x.builds.some((b) => b.cacheability)).slice(0, 10);
  const scriptCounts = new Map<string, number>();
  for (const x of scripts) for (const t of jobCacheability(x.builds)!.scriptTargets) scriptCounts.set(t, (scriptCounts.get(t) ?? 0) + 1);
  const scriptTargets = [...scriptCounts].filter(([, n]) => n >= 3 && n >= scripts.length * 0.6).map(([t]) => t);
  const share = total > 0 ? job.uncacheable / total : 0;
  if ((share < 0.02 || job.uncacheable < 10) && scriptTargets.length === 0) return [];
  const factor = compileParallelism(r);
  const hits = r.builds.reduce((a, b) => a + b.cacheHits, 0);
  const lookups = hits + r.builds.reduce((a, b) => a + b.cacheMisses, 0);
  const hitRate = lookups > 0 ? hits / lookups : 0;
  let ms = 0;
  for (const b of r.builds)
    for (const t of b.cacheability?.targets ?? []) {
      const time = b.targets.find((x) => x.name === t.target);
      if (time) ms += time.compileMs * (t.uncacheable / Math.max(1, t.cacheable + t.uncacheable));
    }
  const groups = groupReasons(job.reasons);
  const top = groups[0];
  const pct = Math.round(share * 100);
  const items = [
    ...groups.slice(0, 6).map((g) => ({ name: g.what, value: `${plural(g.tasks, "task")} in ${g.targets.filter(Boolean).slice(0, 4).join(", ") || "the build"}${g.targets.length > 4 ? ` and ${g.targets.length - 4} more` : ""}: ${g.fix}` })),
    ...scriptTargets.slice(0, 4).map((t) => ({ name: `${t}: likely a script-generated input`, value: `misses in ${scriptCounts.get(t)} of the last ${scripts.length} jobs after its Run Script phase, while the rest of the build hits. If the script writes a source file (a build number, a date, generated code) on every build, write it only when its content changes.` })),
  ];
  return [
    {
      kind: "uncacheable",
      title: job.uncacheable > 0 ? `${pct}% of compile tasks can't use the cache` : `${plural(scriptTargets.length, "target")} miss after a Run Script phase`,
      detail:
        job.uncacheable > 0
          ? `In the newest job, ${job.uncacheable.toLocaleString("en")} of ${total.toLocaleString("en")} compile tasks ran without the compilation cache${groups.length ? `, for ${plural(groups.length, "reason")} Xcode named` : ""}.`
          : "These targets recompile on almost every build although the rest of it comes from the cache, and a Run Script phase of theirs runs first.",
      fix: top ? top.fix : "See each target.",
      saveMs: job.uncacheable > 0 && ms > 0 ? Math.round(ms * factor * hitRate) : null,
      items,
    },
  ];
};

// Swift packages fetched on every job: worth a package cache once fetching takes 20 s or more.
const packageFetch = (reports: ReadonlyArray<CiReport>): Array<Finding> => {
  const withRemote = reports.filter((r) => (r.packages?.remotePins ?? 0) > 0 && (r.packages?.fetchMs ?? r.packages?.resolveMs) != null);
  if (withRemote.length < 2) return [];
  const fetch = median(withRemote.map((r) => r.packages!.fetchMs ?? r.packages!.resolveMs ?? 0));
  if (fetch < 20_000) return [];
  const resolve = median(withRemote.map((r) => r.packages!.resolveMs ?? 0));
  const pins = withRemote[0]!.packages!.remotePins!;
  return [
    {
      kind: "package-fetch",
      title: `Swift packages take ${seconds(fetch)} to fetch in every job`,
      detail: `Xcode clones ${plural(pins, "remote package")} before each build (median of ${plural(withRemote.length, "job")}: ${seconds(fetch)} fetching and checking out, ${seconds(resolve)} resolving in all).`,
      fix: "Warmbuild's Action 1.13 or later brings SourcePackages back on a fresh runner when the job signs in with GitHub OIDC (input packages, on by default) and the checkout commits Package.resolved. With a token, or another CI, cache the clones with actions/cache: path SourcePackages, key from hashFiles('**/Package.resolved') and the Xcode version, restored before xcodebuild, and pass -clonedSourcePackagesDirPath SourcePackages to every xcodebuild call so resolution finds them.",
      saveMs: null,
      items: [],
    },
  ];
};

const MAX_CRASH_ITEMS = 6;

// Where the Swift compiler crashed in the newest job. When it crashed while recording a diagnostic
// for the compilation cache, the statement has an ordinary error, or only a warning, that the
// build never printed. Seen with Xcode 26.6 and Warmbuild's settings; Xcode 27 printed the same
// warning.
const compilerCrashes = (reports: ReadonlyArray<CiReport>): Array<Finding> => {
  const crashes = new Map<string, CompilerCrash>();
  for (const build of reports[0]!.builds) {
    for (const crash of build.compilerCrashes ?? []) crashes.set(`${crash.file}:${crash.line}`, crash);
  }
  if (crashes.size === 0) return [];
  const hidden = [...crashes.values()].filter((crash) => crash.hidesDiagnostic).length;
  const items = [...crashes].slice(0, MAX_CRASH_ITEMS).map(([place, crash]) => ({
    name: place,
    value: crash.target ? `in ${crash.target}` : "target unknown",
  }));
  if (hidden === 0) {
    return [
      {
        kind: "compiler-crash",
        title: `The Swift compiler crashed in ${plural(crashes.size, "place")}`,
        detail: "It crashed while type-checking these statements; the stack is in the build log.",
        fix: "Simplify the statement, or build it with another Xcode to see whether the crash is its own.",
        saveMs: null,
        items,
      },
    ];
  }
  return [
    {
      kind: "compiler-crash",
      title: `The Swift compiler crashed instead of printing ${plural(hidden, "diagnostic")}`,
      detail:
        "The compiler had an error, or only a warning, for these statements and crashed while " +
        "recording it for the compilation cache, so the build failed without the message. " +
        "Xcode 26's compiler does this when a prefix map renames the source files; Xcode 27's " +
        "does not.",
      fix:
        "Update the Warmbuild Action: it no longer maps source paths for Xcode 26. To read the " +
        "message now, run that xcodebuild once without Warmbuild's settings " +
        "(env -u XCODE_XCCONFIG_FILE xcodebuild …; a setting on the command line does not " +
        "override them).",
      saveMs: null,
      items,
    },
  ];
};

export const findings = (reports: ReadonlyArray<CiReport>): Array<Finding> => {
  if (reports.length === 0) return [];
  const recent = reports.slice(0, 30);
  return [
    ...assets(recent),
    ...targetMisses(recent),
    ...slowModules(recent),
    ...slowTests(recent),
    ...flakyTests(recent),
    ...simulator(recent),
    ...statCache(recent),
    ...typecheck(recent),
    ...moduleSplit(reports.slice(0, 60)),
    ...uncacheable(recent),
    ...packageFetch(recent),
    ...compilerCrashes(recent),
  ].sort((a, b) => (b.saveMs ?? -1) - (a.saveMs ?? -1));
};

// The dashboard's view of a repository: one row per job (newest first), the median split, findings.
const jobRow = (id: number, createdAt: number, r: CiReport) => ({
    id,
    createdAt,
    workflow: r.job.workflow,
    job: r.job.job,
    runId: r.job.runId,
    runAttempt: r.job.runAttempt,
    ref: r.job.ref,
    sha: r.job.sha,
    event: r.job.event,
    pr: r.job.pr,
    wallMs: r.finishedAt - r.startedAt,
    split: timeSplit(r),
    cacheHits: sum(r.builds.map((b) => b.cacheHits)),
    cacheMisses: sum(r.builds.map((b) => b.cacheMisses)),
    passed: sum(r.tests.map((t) => t.passed)),
    failed: sum(r.tests.map((t) => t.failed)),
    flaky: sum(r.tests.map((t) => t.flaky)),
    cacheable: jobCacheability(r.builds)?.cacheable ?? null,
    uncacheable: jobCacheability(r.builds)?.uncacheable ?? null,
    uploadedBytes: r.cache?.bytesUp ?? null,
});

export const insightsOf = (repository: string, rows: ReadonlyArray<{ readonly id: number; readonly createdAt: number; readonly report: CiReport }>) => {
  const jobs = rows.map((r) => jobRow(r.id, r.createdAt, r.report));
  const split = Object.fromEntries(SplitKeys.map((k) => [k, Math.round(median(jobs.map((j) => j.split[k] ?? 0)))]));
  return {
    repository,
    jobs,
    split,
    findings: findings(rows.map((r) => r.report)),
    latest: rows[0] ? withoutCrashTexts(rows[0].report) : null,
    selection: selectionSummary(rows),
    testCache: testCacheSummary(rows),
    crashes: crashGroups(rows),
    typecheck: typecheckView(rows.map((r) => r.report)),
    modules: modulesView(rows.map((r) => r.report)),
    environment: environmentView(rows),
  };
};
