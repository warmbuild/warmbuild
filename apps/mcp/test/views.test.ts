import type { StoredCiReport } from "@warmbuild/api";
import { describe, expect, it } from "vitest";
import { cacheMissView } from "../src/cache-miss-view.ts";
import { ciReportView, insightsView, pickReport, selectionView, testsView } from "../src/views.ts";
import { history, selection, stored, target } from "./fixtures.ts";

const rows = history();

const keysNote =
  " Cache keys are hashes, so this compares each job's recorded Xcode, runner, ref, event " +
  "and commit, not the keys' inputs.";
const missing = { targets: [target("App", 60_000, 10, 30)] };
const verdictOf = (jobs: ReadonlyArray<StoredCiReport>, name = "App") =>
  cacheMissView(jobs, name, 10).verdict;

describe("latest_ci_report", () => {
  it("picks the newest job, or the newest for a branch, pull request or id", () => {
    expect(pickReport(rows, {})?.id).toBe(5);
    expect(pickReport(rows, { branch: "main" })?.id).toBe(5);
    expect(pickReport(rows, { pr: 42 })?.id).toBe(3);
    expect(pickReport(rows, { branch: "refs/pull/42/merge" })?.id).toBe(3);
    expect(pickReport(rows, { jobId: 2 })?.id).toBe(2);
    expect(pickReport(rows, { pr: 7 })).toBeUndefined();
  });

  it("says where the minutes went, how the cache did and which tests failed, compactly", () => {
    const v = ciReportView(pickReport(rows, {})!, rows);
    expect(v).toMatchObject({
      jobId: 5,
      ref: "refs/heads/main",
      xcode: "26.3",
      wallSec: 300,
      sha: "0005abcdef01",
    });
    expect(Object.keys(v.timeSec)[0]).toBe("compile");
    expect(v.timeSec).toMatchObject({ compile: 100, tests: 60, waiting: 25 });
    expect(v.cache).toEqual({ hits: 30, misses: 30, hitRate: 0.5 });
    expect(v.targets[0]).toEqual({ name: "App", compileSec: 60, hits: 10, misses: 30 });
    expect(v.tests).toMatchObject({
      failed: 1,
      flaky: 1,
      failedTests: { items: ["AppTests/Cart/testTotal()"], more: 0 },
      flakyTests: { items: ["AppTests/Net/testRetry()"] },
    });
    expect(v.findings.length).toBeLessThanOrEqual(3);
    expect(JSON.stringify(v).length).toBeLessThan(3000);
  });
});

describe("why_cache_miss", () => {
  it("compares a target's jobs with the last one without misses", () => {
    const v = cacheMissView(rows, "App", 10);
    expect(v.jobs.map((j) => [j.jobId, j.misses])).toEqual([
      [5, 30],
      [4, 0],
      [3, 0],
      [2, 0],
      [1, 0],
    ]);
    expect(v.lastJobWithoutMisses).toBe(4);
    expect(v.changed).toContainEqual({ field: "xcode", from: "26.2", to: "26.3" });
    expect(v.verdict).toMatch(/^Xcode changed/);
  });

  it("without a target, takes the newest job's target with the most misses", () => {
    const v = cacheMissView(rows, undefined, 10);
    expect(v.target).toBe("App");
    expect(v.candidates).toEqual([{ name: "App", hits: 10, misses: 30, compileSec: 60 }]);
  });

  it("says when nothing missed or a target never hit", () => {
    expect(cacheMissView([stored(1)], undefined, 10).verdict).toMatch(/no cache misses/);
    expect(
      cacheMissView(
        [
          stored(2, { targets: [target("Gen", 5000, 0, 9)] }),
          stored(1, { targets: [target("Gen", 5000, 0, 8)] }),
        ],
        "Gen",
        10,
      ).verdict,
    ).toMatch(/No recent job built Gen without misses/);
    expect(cacheMissView(rows, "Nope", 10).verdict).toMatch(
      /No recent job reports the target Nope/,
    );
  });

  describe("verdicts", () => {
    it("names a newer Xcode or runner image", () => {
      expect(verdictOf(rows)).toBe(
        "Xcode changed since the last job without misses; keys differ between Xcode versions, " +
          "so the cache refills on the next default-branch build." +
          keysNote,
      );
      expect(verdictOf([stored(2, { ...missing, runner: "macos-15 arm64" }), stored(1)])).toBe(
        "The runner image changed since the last job without misses; a different SDK or " +
          "toolchain gives different keys." +
          keysNote,
      );
    });

    it("blames expiry when nothing recorded changed", () => {
      const sameCommit = { ...stored(1, missing), id: 2, createdAt: stored(2).createdAt };
      expect(verdictOf([sameCommit, stored(1)])).toBe(
        "Job 1 had the same Xcode, runner, ref, event and commit without misses: the cache " +
          "entries were likely gone (expired after 14 days) or the build ran different settings." +
          keysNote,
      );
    });

    it("lists the other fields that changed", () => {
      const view = cacheMissView(
        [stored(2, { ...missing, ref: "refs/heads/feature" }), stored(1)],
        "App",
        10,
      );
      expect(view.changed).toEqual([
        { field: "ref", from: "refs/heads/main", to: "refs/heads/feature" },
        { field: "sha", from: "0001abcdef01", to: "0002abcdef01" },
      ]);
      expect(view.verdict).toBe(
        "Since job 1 (no misses) the ref, sha changed: sources or settings that differ from " +
          "what CI built miss until the default branch builds them." +
          keysNote,
      );
    });

    it("says when the newest job had no misses in the target, or never filled the cache", () => {
      expect(verdictOf([stored(1)])).toBe("The newest job had no misses in App." + keysNote);
      expect(verdictOf([stored(1, missing)])).toBe(
        "No recent job built App without misses: CI may not fill the cache for it (only pushes " +
          "to the default branch write), or one of its inputs changes on every build (a " +
          "generated file, a build number, a timestamp)." +
          keysNote,
      );
    });
  });
});

describe("tests", () => {
  it("lists flaky, failing and slow tests", () => {
    expect(testsView(rows, "flaky", 10)).toEqual([
      expect.objectContaining({ id: "AppTests/Net/testRetry()", flakyJobs: 2 }),
    ]);
    expect(testsView(rows, "failing", 10).map((t) => [t.id, t.failedJobs])).toEqual([
      ["AppTests/Cart/testTotal()", 2],
    ]);
    const slow = testsView(rows, "slow", 2);
    expect(slow.map((t) => t.id)).toEqual([
      "AppTests/Login/testSignIn()",
      "AppTests/Net/testRetry()",
    ]);
    expect(slow[0]).toMatchObject({ medianSec: 4, last: { result: "Passed" } });
  });
});

describe("pr_test_selection", () => {
  it("shows what a pull request ran and why, and failures its selection skipped", () => {
    const v = selectionView(rows, 42)!;
    expect(v).toMatchObject({
      pr: 42,
      jobId: 3,
      ranAll: false,
      reason: "3 changed files reach 2 test suites",
      selectedTests: 2,
      totalTests: 40,
    });
    expect(v.selected).toEqual({ items: ["AppTests/Login", "AppTests/Feed"], more: 0 });
    // Cart/testTotal failed on main right after #42 merged, and #42's selection did not run it.
    expect(v.missedFailures).toEqual([
      { test: "AppTests/Cart/testTotal()", sha: "0004abcdef01", runId: "1004" },
    ]);
    expect(selectionView(rows, 7)).toBeNull();
  });

  it("caps long selections", () => {
    const ids = Array.from({ length: 100 }, (_, i) => `AppTests/S${i}`);
    const v = selectionView(
      [stored(1, { pr: 9, event: "pull_request", selection: selection({ ids }) })],
      9,
    )!;
    expect(v.selected.items).toHaveLength(40);
    expect(v.selected.more).toBe(60);
  });
});

describe("build_insights", () => {
  it("summarises the median job, findings and test selection", () => {
    const v = insightsView("acme/app", rows);
    expect(v).toMatchObject({ repository: "acme/app", jobs: 5, medianWallSec: 300 });
    expect(v.medianJobSec.compile).toBe(100);
    expect(v.selection).toMatchObject({ jobs: 1, ranAll: 0, missedFailures: 1 });
    expect(v.findings.every((f) => f.items.length <= 5)).toBe(true);
  });
});
