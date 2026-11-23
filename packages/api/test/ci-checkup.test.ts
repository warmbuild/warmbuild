import { describe, expect, it } from "@effect/vitest";
import {
  ciCheckup,
  type CheckupInput,
  type GitHubJob,
  type GitHubRun,
  MACOS_PRICES,
  percentile,
  runnerKind,
} from "../src/ci-checkup.ts";
import { workflowSteps } from "../src/step-category.ts";
import alamofire from "./fixtures/checkup/alamofire.json";
import sqliteData from "./fixtures/checkup/sqlite-data.json";

// Cut from public runs of Alamofire/Alamofire and pointfreeco/sqlite-data (GitHub's API shape).
const workflows = import.meta.glob<string>("./fixtures/checkup/*.yml", {
  query: "?raw",
  import: "default",
  eager: true,
});
const alamofireWorkflow = workflows["./fixtures/checkup/alamofire-ci.yml"] ?? "";

// The two medians and ranges of apps/web/ui/content/benchmarks.ts.
const benchmarks = [
  { project: "IceCubes", median: 2.16, min: 1.14, max: 3.68 },
  { project: "Wikipedia iOS", median: 1.93, min: 1.14, max: 2.77 },
];

const checkup = (input: Omit<CheckupInput, "benchmarks">) => {
  const result = ciCheckup({ ...input, benchmarks });
  if (result === undefined) throw new Error("no macOS jobs in the fixture");
  return result;
};

const alamofireInput = {
  ...alamofire,
  workflowSteps: { ".github/workflows/ci.yml": workflowSteps(alamofireWorkflow) },
};

const shareOf = (result: ReturnType<typeof checkup>, category: string) =>
  result.categories.find((entry) => entry.category === category)?.share ?? 0;

describe("ciCheckup on Alamofire", () => {
  const result = checkup(alamofireInput);

  it("reads the matrix-named test steps from the workflow file", () => {
    expect(shareOf(result, "test")).toBeGreaterThan(0.5);
    expect(shareOf(result, "other")).toBeLessThan(0.05);
  });

  it("counts re-attempted runs and the failures by step category", () => {
    expect(result.reruns).toMatchObject({ runs: 3, reattempted: 2 });
    expect(result.failures.byCategory.map((entry) => entry.category)).toContain("test");
    expect(result.failures.failedJobs).toBeLessThanOrEqual(result.failures.jobs);
  });

  it("measures feedback on every attempt of a pull request run", () => {
    expect(result.pullRequests?.runs).toBeGreaterThanOrEqual(3);
    const feedback = result.pullRequests;
    expect(feedback && feedback.p90Sec >= feedback.medianSec).toBe(true);
  });

  it("charges nothing for standard and self-hosted runners in a public repository", () => {
    expect(result.minutes.costPerWeekUsd).toBe(0);
    const kinds = result.minutes.runners.map((entry) => entry.kind).toSorted();
    expect(kinds).toEqual(["self-hosted", "standard"]);
  });

  it("lists at most ten slowest steps, slowest median first", () => {
    const medians = result.slowestSteps.map((step) => step.medianSec);
    expect(medians.length).toBeLessThanOrEqual(10);
    expect(medians).toEqual(medians.toSorted((left, right) => right - left));
  });
});

describe("ciCheckup on sqlite-data", () => {
  const result = checkup(sqliteData);

  it("finds the build-heavy split", () => {
    expect(shareOf(result, "build")).toBeGreaterThan(0.7);
  });

  it("estimates build savings only from the bench's medians", () => {
    const { buildMinutesPerWeek, buildSavedMinutesPerWeek } = result.warmbuild;
    expect(buildSavedMinutesPerWeek?.low).toBe(Math.round(buildMinutesPerWeek * (1 - 1 / 1.93)));
    expect(buildSavedMinutesPerWeek?.high).toBeCloseTo(buildMinutesPerWeek * (1 - 1 / 2.16), -1);
  });
});

const run = (id: number, createdAt: string, overrides: Partial<GitHubRun> = {}): GitHubRun => ({
  id,
  path: ".github/workflows/ci.yml",
  workflow_id: 1,
  event: "push",
  conclusion: "success",
  created_at: createdAt,
  ...overrides,
});

const job = (runId: number, minutes: number, overrides: Partial<GitHubJob> = {}): GitHubJob => ({
  id: runId * 10,
  run_id: runId,
  name: "build",
  labels: ["macos-26"],
  runner_group_name: "GitHub Actions",
  conclusion: "success",
  started_at: "2026-11-02T10:00:00Z",
  completed_at: new Date(Date.parse("2026-11-02T10:00:00Z") + minutes * 60_000).toISOString(),
  steps: [],
  ...overrides,
});

describe("ciCheckup cost and pace", () => {
  it("bills a private repository's jobs rounded up to whole minutes", () => {
    const runs = [run(1, "2026-11-01T00:00:00Z"), run(2, "2026-11-08T00:00:00Z")];
    const jobs = [job(1, 10.2), job(2, 4, { labels: ["macos-latest-xlarge"] })];
    const result = checkup({ repository: "a/b", isPrivate: true, runs, jobs });
    // Two runs over seven days is one week: 11 minutes standard plus 4 minutes xlarge.
    const expected = 11 * MACOS_PRICES.standard + 4 * MACOS_PRICES.xlarge;
    expect(result.minutes.costPerWeekUsd).toBeCloseTo(expected, 2);
    expect(result.minutes.billedPerWeek).toBe(15);
  });

  it("charges for larger runners in a public repository too, never for self-hosted", () => {
    const runs = [run(1, "2026-11-01T00:00:00Z"), run(2, "2026-11-08T00:00:00Z")];
    const jobs = [
      job(1, 10, { labels: ["macos-26-large"] }),
      job(2, 10, { labels: ["self-hosted", "macOS"], runner_group_name: "Default" }),
    ];
    const result = checkup({ repository: "a/b", isPrivate: false, runs, jobs });
    expect(result.minutes.costPerWeekUsd).toBeCloseTo(10 * MACOS_PRICES.large, 2);
  });

  it("measures the pace on the longer history, and the minutes on the sampled runs", () => {
    const runs = [run(1, "2026-11-08T00:00:00Z")];
    const history = [
      run(1, "2026-11-08T00:00:00Z"),
      run(2, "2026-11-04T00:00:00Z"),
      run(3, "2026-10-25T00:00:00Z"),
    ];
    const result = checkup({
      repository: "a/b",
      isPrivate: false,
      runs,
      jobs: [job(1, 20)],
      history,
    });
    // Three runs over 14 days is 1.5 runs a week, of 20 minutes each.
    expect(result.pace.runsPerWeek).toBe(1.5);
    expect(result.minutes.perWeek).toBe(30);
  });

  it("projects a burst of runs from at least one day, not from its hours", () => {
    const runs = [run(1, "2026-11-08T10:00:00Z"), run(2, "2026-11-08T11:00:00Z")];
    const result = checkup({
      repository: "a/b",
      isPrivate: false,
      runs,
      jobs: [job(1, 5), job(2, 5)],
    });
    expect(result.pace.runsPerWeek).toBe(14);
  });

  it("has nothing to say about runs without macOS jobs", () => {
    const linux = job(1, 5, { labels: ["ubuntu-latest"] });
    const input = { repository: "a/b", isPrivate: false, runs: [run(1, "2026-11-08T00:00:00Z")] };
    expect(ciCheckup({ ...input, jobs: [linux], benchmarks })).toBeUndefined();
  });
});

describe("runnerKind", () => {
  it("tells hosted sizes from labels, and self-hosted runners from their group", () => {
    expect(runnerKind(job(1, 1))).toBe("standard");
    expect(runnerKind(job(1, 1, { labels: ["macos-26-xlarge"] }))).toBe("xlarge");
    expect(runnerKind(job(1, 1, { labels: ["self-xcode261"], runner_group_name: "all" }))).toBe(
      "self-hosted",
    );
  });

  it("goes by the label for a job cancelled before it got a runner", () => {
    expect(runnerKind(job(1, 0, { runner_group_name: "" }))).toBe("standard");
    const unknown = job(1, 0, { labels: ["self-xcode261"], runner_group_name: "" });
    expect(runnerKind(unknown)).toBe("self-hosted");
  });
});

describe("percentile", () => {
  it("takes the nearest rank", () => {
    expect(percentile([5, 1, 3, 2, 4], 0.5)).toBe(3);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9)).toBe(9);
    expect(percentile([], 0.5)).toBe(0);
  });
});
