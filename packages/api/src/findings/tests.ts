import type { CiReport } from "../ci-report/ci-report.ts";
import type { Finding } from "./findings.ts";
import { median, plural, seconds, sum } from "../report-figures.ts";

const casesOf = (r: CiReport) => r.tests.flatMap((t) => t.cases);

export const slowTests = (reports: ReadonlyArray<CiReport>): Array<Finding> => {
  const per = new Map<string, Array<number>>();
  for (const r of reports)
    for (const c of casesOf(r))
      per.set(c.id, [...(per.get(c.id) ?? []), c.ms / Math.max(1, c.runs)]);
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

export const flakyTests = (reports: ReadonlyArray<CiReport>): Array<Finding> => {
  const stats = new Map<
    string,
    { flaky: number; failed: number; passed: number; retryMs: number }
  >();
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
      items: flaky.map((f) => ({
        name: f.id,
        value: `${f.flaky} retried, ${f.failed} failed, ${f.passed} passed`,
      })),
    },
  ];
};

export const simulator = (reports: ReadonlyArray<CiReport>): Array<Finding> => {
  const runs = reports.flatMap((r) => r.tests.filter((t) => /Simulator/i.test(t.destination)));
  if (runs.length === 0) return [];
  const out: Array<Finding> = [];
  const wait = median(runs.map((t) => t.waitMs));
  if (wait >= 20_000) {
    out.push({
      kind: "simulator-wait",
      title: `Tests wait ${seconds(wait)} for the Simulator after the build`,
      detail:
        "Time from the end of the build to the first test: booting the Simulator, installing and launching the test runner.",
      fix: "Boot the Simulator in the background before the build starts (xcrun simctl boot <udid>, or xcrun simctl bootstatus <udid> -b &), so it is ready when the build ends. The saving assumes about 10 s remain for install and launch.",
      saveMs: Math.round(Math.max(0, wait - 10_000)),
      items: [...new Set(runs.map((t) => t.destination))].slice(0, 5).map((d) => ({
        name: d,
        value: seconds(median(runs.filter((t) => t.destination === d).map((t) => t.waitMs))),
      })),
    });
  }
  const after = median(runs.map((t) => t.afterMs));
  if (after >= 30_000) {
    out.push({
      kind: "test-teardown",
      title: `xcodebuild spends ${seconds(after)} after the last test`,
      detail:
        "Time from the last test to the end of the test action: collecting diagnostics and logs, writing the result bundle, shutting down.",
      fix: "Pass -collect-test-diagnostics never to xcodebuild test unless you read those diagnostics (on a GitHub macOS runner it cut this from 129 s to 25 s). The saving assumes about 10 s remain to write the result bundle.",
      saveMs: Math.round(Math.max(0, after - 10_000)),
      items: [],
    });
  }
  return out;
};
