import type { TestKind, TestStat } from "@warmbuild/api/TestStats";

const seconds = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`);

const HEADS: Record<TestKind, string> = {
  slow: "slowest tests (median of the jobs that recorded them)",
  flaky: "flaky tests (failed, then passed on a retry)",
  failing: "failing tests (failed every run of a job)",
};

// A table of the slowest, flaky or failing tests over a repository's recent CI jobs.
export const formatTestStats = (repository: string, kind: TestKind, tests: ReadonlyArray<TestStat>): Array<string> => {
  if (tests.length === 0) return [`${repository}: no ${kind} tests in the recent CI reports`];
  const rows = tests.map((t) => {
    const count = kind === "slow" ? `${t.jobs} job${t.jobs === 1 ? "" : "s"}` : `${kind === "flaky" ? t.flakyJobs : t.failedJobs} of ${t.jobs} jobs`;
    const last = `last ${t.lastResult.toLowerCase() || "?"}${t.lastPr === null ? "" : ` in PR #${t.lastPr}`}`;
    return [t.id, kind === "slow" ? `${seconds(t.medianMs)} (max ${seconds(t.maxMs)})` : count, kind === "slow" ? count : last];
  });
  const widths = [0, 1].map((i) => Math.max(...rows.map((r) => r[i]!.length)));
  return [`${repository}: ${HEADS[kind]}`, "", ...rows.map((r) => `${r[0]!.padEnd(widths[0]!)}  ${r[1]!.padEnd(widths[1]!)}  ${r[2]}`)];
};
