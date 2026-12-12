import { describe, expect, it } from "@effect/vitest";
import type { CiReport, TestCase } from "../src/ci-report/ci-report.ts";
import { selects, selectionSummary } from "../src/selection-insights.ts";

const run = (cases: Array<TestCase>, testMs = 600_000): CiReport["tests"][number] => ({
  title: "Test App",
  destination: "iPhone 17",
  startedAt: 0,
  wallMs: testMs,
  waitMs: 0,
  afterMs: 0,
  testMs,
  passed: 10,
  failed: cases.filter((c) => c.result === "Failed").length,
  skipped: 0,
  flaky: 0,
  total: 10,
  cases,
});

const report = (job: Partial<CiReport["job"]>, rest: Partial<CiReport> = {}): CiReport => ({
  version: 1,
  job: {
    workflow: "iOS",
    job: "app",
    runId: "1",
    runAttempt: 1,
    sha: "s",
    ref: "refs/heads/main",
    event: "push",
    pr: null,
    runner: "",
    xcode: "",
    ...job,
  },
  startedAt: 0,
  finishedAt: 1,
  cache: null,
  builds: [],
  tests: [],
  catalogs: [],
  cars: [],
  problems: [],
  ...rest,
});

const pick = (ids: Array<string>, selected = 10): NonNullable<CiReport["selection"]> => ({
  all: false,
  reason: "1 Swift file changed",
  base: "b",
  changed: 1,
  selectedTests: selected,
  totalTests: 100,
  ids,
  targets: ["AppTests", "CoreTests"],
});

const failed = (id: string): TestCase => ({ id, ms: 10, result: "Failed", runs: 1, failures: 1 });
const passed = (id: string): TestCase => ({ id, ms: 10, result: "Passed", runs: 1, failures: 0 });

describe("selection insights", () => {
  it("matches failed tests against suites, functions and unknown targets", () => {
    const s = pick(["AppTests/CartTests", "CoreTests/ticks()"]);
    expect(selects(s, "AppTests/CartTests/testTotal()")).toBe(true);
    expect(selects(s, "AppTests/PriceTests/testZero()")).toBe(false);
    expect(selects(s, "CoreTests/ticks()")).toBe(true);
    expect(selects(s, "AppUITests/FlowTests/testFlow()")).toBe(true);
    expect(selects({ ...s, all: true }, "AppTests/PriceTests/testZero()")).toBe(true);
  });

  it("counts a new default-branch failure a merged pull request skipped as a miss", () => {
    const rows = [
      report(
        { sha: "m3", runId: "30" },
        {
          merged: [13],
          tests: [
            run([
              failed("AppTests/PriceTests/testZero()"),
              failed("AppTests/OldTests/testBroken()"),
            ]),
          ],
        },
      ),
      report({ sha: "m2", runId: "20" }, { merged: [12] }),
      report(
        { event: "pull_request", pr: 13, ref: "refs/pull/13/merge" },
        { selection: pick(["AppTests/PriceTests"], 5), tests: [run([], 60_000)] },
      ),
      report(
        { event: "pull_request", pr: 12, ref: "refs/pull/12/merge" },
        { selection: pick(["AppTests/CartTests"], 20), tests: [run([], 120_000)] },
      ),
      report(
        { sha: "m1", runId: "10" },
        { merged: [11], tests: [run([failed("AppTests/OldTests/testBroken()")])] },
      ),
    ].map((report, i) => ({ createdAt: 1000 - i, report }));
    const s = selectionSummary(rows)!;
    expect([s.jobs, s.ranAll, s.medianTotal]).toEqual([2, 0, 100]);
    expect(s.checkedFailures).toBe(1);
    expect(s.misses).toEqual([
      { test: "AppTests/PriceTests/testZero()", sha: "m3", runId: "30", at: 1000, pr: 12 },
    ]);
    expect(s.savedMs).toBe(570_000 + 480_000);
  });

  it("does not count flaky tests", () => {
    const rows = [
      report(
        { sha: "m2" },
        { merged: [5], tests: [run([failed("AppTests/PriceTests/testZero()")])] },
      ),
      report(
        { sha: "m1" },
        { tests: [run([{ ...passed("AppTests/PriceTests/testZero()"), runs: 2, failures: 1 }])] },
      ),
      report({ event: "pull_request", pr: 5 }, { selection: pick([]) }),
    ].map((report, i) => ({ createdAt: 100 - i, report }));
    const s = selectionSummary(rows)!;
    expect([s.checkedFailures, s.misses]).toEqual([0, []]);
  });

  it("is absent without selecting jobs", () => {
    expect(selectionSummary([{ createdAt: 1, report: report({}) }])).toBeNull();
  });
});
