import { describe, expect, it } from "@effect/vitest";
import type { CiReport } from "../src/ci-report/ci-report.ts";
import { passingPushes } from "../src/selection-insights.ts";

interface Outcome {
  readonly sha: string;
  readonly job?: string;
  readonly failed?: number;
  readonly passed?: number;
}

const run = (passed: number, failed: number): CiReport["tests"][number] => ({
  title: "Test App",
  destination: "iPhone 17",
  startedAt: 0,
  wallMs: 1,
  waitMs: 0,
  afterMs: 0,
  testMs: 1,
  passed,
  failed,
  skipped: 0,
  flaky: 0,
  total: passed + failed,
  cases: [],
});

const push = ({ sha, job = "app", failed = 0, passed = 5 }: Outcome): CiReport => ({
  version: 1,
  job: {
    workflow: "iOS",
    job,
    runId: "1",
    runAttempt: 1,
    sha,
    ref: "refs/pull/7/merge",
    event: "pull_request",
    pr: 7,
    runner: "",
    xcode: "",
  },
  startedAt: 0,
  finishedAt: 1,
  cache: null,
  builds: [],
  tests: passed + failed === 0 ? [] : [run(passed, failed)],
  catalogs: [],
  cars: [],
  problems: [],
});

describe("passing pushes of a pull request", () => {
  it("lists the merge commits whose tests passed, newest first", () => {
    const reports = [push({ sha: "c" }), push({ sha: "b" }), push({ sha: "a" })];
    expect(passingPushes(reports)).toEqual(["c", "b", "a"]);
  });

  it("skips a push that failed a test, and one that never reached the tests", () => {
    const reports = [
      push({ sha: "d" }),
      push({ sha: "c", failed: 1 }),
      push({ sha: "b", passed: 0 }),
      push({ sha: "a" }),
    ];
    expect(passingPushes(reports)).toEqual(["d", "a"]);
  });

  it("judges a push by its latest attempt of each job", () => {
    const rerunPassed = [push({ sha: "b" }), push({ sha: "b", failed: 2 })];
    expect(passingPushes(rerunPassed)).toEqual(["b"]);
    const rerunFailed = [push({ sha: "b", failed: 2 }), push({ sha: "b" })];
    expect(passingPushes(rerunFailed)).toEqual([]);
  });

  it("needs every job of the push that reached the tests to pass", () => {
    const reports = [
      push({ sha: "b", job: "app" }),
      push({ sha: "b", job: "packages", failed: 1 }),
      push({ sha: "a", job: "app" }),
      push({ sha: "a", job: "packages", passed: 0 }),
    ];
    expect(passingPushes(reports)).toEqual(["a"]);
  });

  it("returns at most the limit", () => {
    const reports = ["e", "d", "c", "b", "a"].map((sha) => push({ sha }));
    expect(passingPushes(reports, 2)).toEqual(["e", "d"]);
  });
});
