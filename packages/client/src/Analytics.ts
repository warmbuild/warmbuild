import type { StoredCiReport } from "@warmbuild/api";
import type { FindingView, Insights, JobRow } from "@warmbuild/api/WebApi";

// Read-only views of the CI report data the dashboard shows: what CI jobs spent their time on, how
// the cache did per target, and the findings. Names, durations and counts only; no source or logs.

const pad = (s: string, n: number) => (s.length >= n ? s : s + " ".repeat(n - s.length));
const padLeft = (s: string, n: number) => (s.length >= n ? s : " ".repeat(n - s.length) + s);

export const duration = (ms: number) => {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = ms / 1000;
  if (s < 90) return `${s.toFixed(s < 10 ? 1 : 0)} s`;
  const m = Math.floor(s / 60);
  return `${m} min ${Math.round(s - m * 60)} s`;
};

const day = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");
const rate = (hits: number, misses: number) => (hits + misses === 0 ? "-" : `${Math.round((100 * hits) / (hits + misses))}%`);
const shortRef = (ref: string) => ref.replace(/^refs\/heads\//, "").replace(/^refs\/pull\/(\d+)\/merge$/, "PR #$1");

// `main` and `refs/heads/main` name the same branch.
export const refMatches = (ref: string, branch: string) => ref === branch || ref === `refs/heads/${branch}`;

export const builds = (jobs: ReadonlyArray<JobRow>, options: { readonly branch?: string | undefined; readonly limit: number }) =>
  jobs.filter((j) => !options.branch || refMatches(j.ref, options.branch)).slice(0, options.limit);

export const formatBuilds = (repository: string, jobs: ReadonlyArray<JobRow>) => {
  if (jobs.length === 0) return [`${repository}: no CI reports yet`];
  const lines = [`${repository}: ${jobs.length} job${jobs.length === 1 ? "" : "s"}, newest first`, ""];
  lines.push(`${pad("id", 7)} ${pad("when (UTC)", 16)} ${pad("job", 22)} ${pad("ref", 18)} ${padLeft("wall", 12)} ${padLeft("hits", 6)} ${padLeft("misses", 6)} ${padLeft("rate", 5)}  tests`);
  for (const j of jobs) {
    const tests = j.passed + j.failed + j.flaky === 0 ? "-" : `${j.passed} passed, ${j.failed} failed, ${j.flaky} flaky`;
    lines.push(
      `${pad(String(j.id), 7)} ${pad(day(j.createdAt), 16)} ${pad(`${j.workflow}/${j.job}`.slice(0, 22), 22)} ${pad(shortRef(j.ref).slice(0, 18), 18)} ${padLeft(duration(j.wallMs), 12)} ${padLeft(String(j.cacheHits), 6)} ${padLeft(String(j.cacheMisses), 6)} ${padLeft(rate(j.cacheHits, j.cacheMisses), 5)}  ${tests}`,
    );
  }
  return lines;
};

export const formatSplit = (split: Readonly<Record<string, number>>) =>
  Object.entries(split)
    .filter(([, ms]) => ms > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([k, ms]) => `${k} ${duration(ms)}`)
    .join(", ");

// One job's report, condensed: what the time went to, targets by compile time with their cache
// hits and misses, the slowest tasks and the slowest tests.
export const reportView = (stored: StoredCiReport, top = 15) => {
  const r = stored.report;
  const targets = new Map<string, { name: string; compileMs: number; taskMs: number; cacheHits: number; cacheMisses: number }>();
  for (const b of r.builds)
    for (const t of b.targets) {
      const e = targets.get(t.name) ?? { name: t.name, compileMs: 0, taskMs: 0, cacheHits: 0, cacheMisses: 0 };
      targets.set(t.name, { name: t.name, compileMs: e.compileMs + t.compileMs, taskMs: e.taskMs + t.taskMs, cacheHits: e.cacheHits + t.cacheHits, cacheMisses: e.cacheMisses + t.cacheMisses });
    }
  const categories: Record<string, number> = {};
  for (const b of r.builds) for (const [k, c] of Object.entries(b.categories)) categories[k] = (categories[k] ?? 0) + c.wallMs;
  return {
    id: stored.id,
    repository: stored.repository,
    createdAt: stored.createdAt,
    job: r.job,
    wallMs: r.finishedAt - r.startedAt,
    cache: r.cache,
    categories,
    targets: [...targets.values()].sort((a, b) => b.compileMs - a.compileMs || b.taskMs - a.taskMs).slice(0, top),
    slowTasks: r.builds.flatMap((b) => b.slowTasks).sort((a, b) => b.ms - a.ms).slice(0, top),
    slowTests: r.tests.flatMap((t) => t.cases).sort((a, b) => b.ms - a.ms).slice(0, top),
    tests: r.tests.map((t) => ({ title: t.title, destination: t.destination, wallMs: t.wallMs, passed: t.passed, failed: t.failed, flaky: t.flaky, skipped: t.skipped })),
  };
};

export const formatReport = (stored: StoredCiReport) => {
  const v = reportView(stored);
  const j = v.job;
  const lines = [
    `${v.repository} job ${v.id}: ${j.workflow}/${j.job} on ${shortRef(j.ref)} (${j.sha.slice(0, 8)}, ${j.event}${j.pr ? ` #${j.pr}` : ""}), ${day(v.createdAt)} UTC`,
    `Xcode ${j.xcode || "?"}, runner ${j.runner || "?"}, ${duration(v.wallMs)}`,
  ];
  if (v.cache) lines.push(`Cache: ${v.cache.hits} hits, ${v.cache.misses} misses (${rate(v.cache.hits, v.cache.misses)}), ${(v.cache.bytesDown / 1e6).toFixed(1)} MB down`);
  const split = formatSplit(v.categories);
  if (split) lines.push(`Build time: ${split}`);
  if (v.targets.length) {
    lines.push("", `${pad("target", 32)} ${padLeft("compile", 12)} ${padLeft("hits", 6)} ${padLeft("misses", 6)} ${padLeft("rate", 5)}`);
    for (const t of v.targets) lines.push(`${pad(t.name.slice(0, 32), 32)} ${padLeft(duration(t.compileMs), 12)} ${padLeft(String(t.cacheHits), 6)} ${padLeft(String(t.cacheMisses), 6)} ${padLeft(rate(t.cacheHits, t.cacheMisses), 5)}`);
  }
  if (v.slowTasks.length) {
    lines.push("", "Slowest tasks:");
    for (const t of v.slowTasks.slice(0, 10)) lines.push(`  ${padLeft(duration(t.ms), 10)}  ${t.rule} ${t.item} (${t.target})`);
  }
  for (const t of v.tests) lines.push("", `Tests ${t.title} on ${t.destination}: ${t.passed} passed, ${t.failed} failed, ${t.flaky} flaky, ${t.skipped} skipped, ${duration(t.wallMs)}`);
  if (v.slowTests.length) {
    lines.push("Slowest tests:");
    for (const c of v.slowTests.slice(0, 10)) lines.push(`  ${padLeft(duration(c.ms), 10)}  ${c.id} (${c.result})`);
  }
  return lines;
};

export const formatFindings = (insights: Insights) => {
  if (insights.findings.length === 0) return [`${insights.repository}: no findings over the last ${insights.jobs.length} jobs`];
  const lines = [`${insights.repository}: ${insights.findings.length} finding${insights.findings.length === 1 ? "" : "s"} over the last ${insights.jobs.length} jobs`];
  const split = formatSplit(insights.split);
  if (split) lines.push(`Median job: ${split}`);
  for (const f of insights.findings as ReadonlyArray<FindingView>) {
    lines.push("", `${f.title}${f.saveMs ? ` (estimated ${duration(f.saveMs)} per job)` : ""}`, `  ${f.detail}`);
    if (f.fix) lines.push(`  Fix: ${f.fix}`);
    for (const i of f.items.slice(0, 8)) lines.push(`  - ${i.name}: ${i.value}`);
  }
  return lines;
};

// A target's cache results over recent jobs, and what differed between the newest job and the last
// one in which the target had no misses. Keys are hashes, so this cannot say which input changed;
// it says which of the job's recorded circumstances did.
export interface TargetJob {
  readonly id: number;
  readonly createdAt: number;
  readonly sha: string;
  readonly ref: string;
  readonly event: string;
  readonly xcode: string;
  readonly runner: string;
  readonly hits: number;
  readonly misses: number;
}

export const targetHistory = (target: string, reports: ReadonlyArray<StoredCiReport>) => {
  const jobs: Array<TargetJob> = [];
  for (const s of [...reports].sort((a, b) => b.createdAt - a.createdAt)) {
    const ts = s.report.builds.flatMap((b) => b.targets).filter((t) => t.name === target);
    if (ts.length === 0) continue;
    const j = s.report.job;
    jobs.push({
      id: s.id,
      createdAt: s.createdAt,
      sha: j.sha,
      ref: j.ref,
      event: j.event,
      xcode: j.xcode,
      runner: j.runner,
      hits: ts.reduce((n, t) => n + t.cacheHits, 0),
      misses: ts.reduce((n, t) => n + t.cacheMisses, 0),
    });
  }
  const newest = jobs[0];
  const lastFullHit = jobs.find((j) => j.misses === 0 && j.hits > 0);
  const fields = ["xcode", "runner", "ref", "event", "sha"] as const;
  const changed =
    newest && lastFullHit && newest !== lastFullHit
      ? fields.filter((f) => newest[f] !== lastFullHit[f]).map((f) => ({ field: f, from: lastFullHit[f], to: newest[f] }))
      : [];
  return { target, jobs, lastFullHit: lastFullHit?.id ?? null, changed };
};

export const formatTargetHistory = (h: ReturnType<typeof targetHistory>, repository: string) => {
  if (h.jobs.length === 0) return [`${repository}: no recent job reports the target ${h.target} (names are as in "warmbuild report")`];
  const lines = [`${h.target} in ${repository}, newest first:`, `${pad("job", 7)} ${pad("when (UTC)", 16)} ${pad("ref", 18)} ${pad("xcode", 10)} ${padLeft("hits", 6)} ${padLeft("misses", 6)}`];
  for (const j of h.jobs) lines.push(`${pad(String(j.id), 7)} ${pad(day(j.createdAt), 16)} ${pad(shortRef(j.ref).slice(0, 18), 18)} ${pad(j.xcode.slice(0, 10), 10)} ${padLeft(String(j.hits), 6)} ${padLeft(String(j.misses), 6)}`);
  const newest = h.jobs[0]!;
  lines.push("");
  if (newest.misses === 0) lines.push(`The newest job had no misses in ${h.target}.`);
  else if (h.lastFullHit === null) lines.push(`No recent job had ${h.target} without misses.`);
  else if (h.changed.length === 0) lines.push(`Job ${h.lastFullHit} had no misses in ${h.target}; it ran with the same Xcode, runner, ref, event and commit as job ${newest.id}.`);
  else lines.push(`Since job ${h.lastFullHit} (no misses): ${h.changed.map((c) => `${c.field} ${c.from} → ${c.to}`).join(", ")}.`);
  lines.push("Cache keys are hashes: this compares the jobs' recorded Xcode, runner, ref, event and commit, not the keys' inputs.");
  return lines;
};
