import type { CiReport } from "./CiReport.ts";

const median = (xs: ReadonlyArray<number>) => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};

export interface SelectionMiss {
  // The failed test, target/suite/test.
  readonly test: string;
  // The default-branch job that failed it.
  readonly sha: string;
  readonly runId: string;
  readonly at: number;
  // The pull request whose selection skipped it.
  readonly pr: number;
}

export interface SelectionSummary {
  // Pull-request jobs that selected tests.
  readonly jobs: number;
  readonly ranAll: number;
  // Median share of the tests a selecting job ran, 0–1.
  readonly medianShare: number;
  readonly medianSelected: number;
  readonly medianTotal: number;
  // Test time per selecting job, estimated from the jobs that ran everything.
  readonly savedMsPerJob: number;
  readonly savedMs: number;
  // Default-branch failures checked against the pull requests merged since the job before.
  readonly checkedFailures: number;
  readonly misses: ReadonlyArray<SelectionMiss>;
}

const testMs = (r: CiReport) => r.tests.reduce((a, t) => a + t.testMs, 0);
const failedIds = (r: CiReport) => new Set(r.tests.flatMap((t) => t.cases).filter((c) => c.result === "Failed").map((c) => c.id));

// Did a selection include a test? Selection ids are target/suite (or target/function()); report ids
// are target/suite/test.
export const selects = (selection: NonNullable<CiReport["selection"]>, test: string) =>
  selection.all || selection.ids.some((id) => test === id || test.startsWith(`${id}/`)) || !selection.targets.includes(test.slice(0, test.indexOf("/")));

const isFlaky = (reports: ReadonlyArray<CiReport>, test: string) =>
  reports.some((r) => r.tests.some((t) => t.cases.some((c) => c.id === test && c.failures > 0 && c.result === "Passed")));

// `reports` newest first, as the dashboard reads them.
export const selectionSummary = (reports: ReadonlyArray<{ readonly createdAt: number; readonly report: CiReport }>): SelectionSummary | null => {
  const selecting = reports.filter((r) => r.report.selection && r.report.job.pr !== null);
  if (selecting.length === 0) return null;
  const partial = selecting.filter((r) => !r.report.selection!.all);
  const full = reports.filter((r) => !r.report.selection || r.report.selection.all).map((r) => testMs(r.report)).filter((ms) => ms > 0);
  const fullMs = median(full);
  const share = (s: NonNullable<CiReport["selection"]>) => (s.totalTests > 0 ? s.selectedTests / s.totalTests : 1);
  const saved = partial.map((r) => fullMs * (1 - share(r.report.selection!)));

  // The newest selecting report per pull request.
  const byPr = new Map<number, NonNullable<CiReport["selection"]>>();
  for (const r of selecting) if (!byPr.has(r.report.job.pr!)) byPr.set(r.report.job.pr!, r.report.selection!);

  const misses: Array<SelectionMiss> = [];
  let checked = 0;
  const all = reports.map((r) => r.report);
  // Default-branch jobs that ran everything, oldest first, per workflow and job.
  const mainJobs = reports.filter((r) => r.report.job.event === "push" && (!r.report.selection || r.report.selection.all)).reverse();
  const lastByJob = new Map<string, { failed: Set<string>; pending: Array<number> }>();
  for (const { createdAt, report } of mainJobs) {
    const key = `${report.job.workflow}\0${report.job.job}`;
    const before = lastByJob.get(key);
    const merged = [...(before?.pending ?? []), ...(report.merged ?? [])];
    if (report.tests.length === 0) {
      // A cancelled or build-only job: its merges belong to the next job that ran the tests.
      lastByJob.set(key, { failed: before?.failed ?? new Set(), pending: merged });
      continue;
    }
    const failed = failedIds(report);
    for (const test of failed) {
      // The oldest job read has nothing to compare with: its failures may be older than the window.
      if (!before || before.failed.has(test) || isFlaky(all, test)) continue;
      checked++;
      for (const pr of merged) {
        const selection = byPr.get(pr);
        if (selection && !selects(selection, test)) misses.push({ test, sha: report.job.sha, runId: report.job.runId, at: createdAt, pr });
      }
    }
    lastByJob.set(key, { failed, pending: [] });
  }
  return {
    jobs: selecting.length,
    ranAll: selecting.length - partial.length,
    medianShare: median(selecting.map((r) => share(r.report.selection!))),
    medianSelected: median(selecting.map((r) => r.report.selection!.selectedTests)),
    medianTotal: median(selecting.map((r) => r.report.selection!.totalTests)),
    savedMsPerJob: Math.round(median(saved.length ? saved : [0])),
    savedMs: Math.round(saved.reduce((a, b) => a + b, 0)),
    checkedFailures: checked,
    misses: misses.reverse().slice(0, 50),
  };
};

// Suites to run on every pull request: those that failed or flaked in the default branch's recent
// jobs. `reports` newest first.
export const testHints = (reports: ReadonlyArray<CiReport>, jobs = 10): { readonly failing: Array<string>; readonly flaky: Array<string> } => {
  const suite = (id: string) => id.split("/").slice(0, 2).join("/");
  const failing = new Set<string>();
  const flaky = new Set<string>();
  for (const r of reports.filter((r) => r.job.event === "push").slice(0, jobs)) {
    for (const c of r.tests.flatMap((t) => t.cases)) {
      if (c.result === "Failed") failing.add(suite(c.id));
      else if (c.failures > 0) flaky.add(suite(c.id));
    }
  }
  return { failing: [...failing].sort().slice(0, 200), flaky: [...flaky].sort().slice(0, 200) };
};
