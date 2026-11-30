import type { TestKind, TestStat } from "@warmbuild/api/TestStats";

const seconds = (ms: number) => {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
};

const HEADS: Record<TestKind, string> = {
  slow: "slowest tests (median of the jobs that recorded them)",
  flaky: "flaky tests (passed on a retry, or failed in some jobs and passed in others)",
  failing: "failing tests (failed every run of a job)",
};

// In how many jobs the test was slow, flaky or failing.
const jobsText = (kind: TestKind, test: TestStat) => {
  if (kind === "slow") return `${test.jobs} job${test.jobs === 1 ? "" : "s"}`;
  if (kind === "failing") return `failed in ${test.failedJobs} of ${test.jobs} jobs`;
  return `retried in ${test.flakyJobs}, failed in ${test.failedJobs} of ${test.jobs} jobs`;
};

const lastText = (test: TestStat) => {
  const pr = test.lastPr === null ? "" : ` in PR #${test.lastPr}`;
  return `last ${test.lastResult.toLowerCase() || "?"}${pr}`;
};

// The id, then for slow tests the time and the jobs, for the others the jobs and the last result.
const rowOf = (kind: TestKind, test: TestStat): [string, string, string] => {
  if (kind === "slow") {
    const time = `${seconds(test.medianMs)} (max ${seconds(test.maxMs)})`;
    return [test.id, time, jobsText(kind, test)];
  }
  return [test.id, jobsText(kind, test), lastText(test)];
};

// A table of the slowest, flaky or failing tests over a repository's recent CI jobs.
export const formatTestStats = (
  repository: string,
  kind: TestKind,
  tests: ReadonlyArray<TestStat>,
): Array<string> => {
  if (tests.length === 0) return [`${repository}: no ${kind} tests in the recent CI reports`];
  const rows = tests.map((test) => rowOf(kind, test));
  const idWidth = Math.max(...rows.map((row) => row[0].length));
  const secondWidth = Math.max(...rows.map((row) => row[1].length));
  const lines = rows.map(
    ([id, second, third]) => `${id.padEnd(idWidth)}  ${second.padEnd(secondWidth)}  ${third}`,
  );
  return [`${repository}: ${HEADS[kind]}`, "", ...lines];
};
