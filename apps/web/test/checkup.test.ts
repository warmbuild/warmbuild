// /checkup/: the report's wording, and the site's pointers to the page.
import { checkupChange } from "@warmbuild/api/checkup-change";
import { ciCheckup, type GitHubJob, type GitHubRun } from "@warmbuild/api/ci-checkup";
import { describe, expect, it } from "vitest";
import page from "../ui/checkup/index.html?raw";
import { changeHtml } from "../ui/checkup/change-render.ts";
import { duration } from "../ui/checkup/figures.ts";
import { failureHtml, reportHtml } from "../ui/checkup/render.ts";
import { BENCHMARKS, CHECKUP_BENCHMARKS } from "../ui/content/benchmarks.ts";
import { llmsTxt, sitemapXml } from "../ui/content/landing.ts";
import { hasMarkdownTwin } from "../ui/content/seo.ts";

const run = (id: number, event: string, createdAt: string): GitHubRun => ({
  id,
  path: ".github/workflows/ci.yml",
  workflow_id: 1,
  event,
  conclusion: "success",
  created_at: createdAt,
});

const step = (name: string, from: string, to: string) => ({
  name,
  conclusion: "success",
  started_at: from,
  completed_at: to,
});

const job = (runId: number): GitHubJob => ({
  id: runId,
  run_id: runId,
  name: "<b>build</b>",
  labels: ["macos-26"],
  conclusion: "success",
  started_at: "2026-11-02T10:00:00Z",
  completed_at: "2026-11-02T10:20:00Z",
  steps: [
    step("Run xcodebuild build -scheme <App>", "2026-11-02T10:00:00Z", "2026-11-02T10:12:00Z"),
    step("Run xcodebuild test -scheme App", "2026-11-02T10:12:00Z", "2026-11-02T10:20:00Z"),
  ],
});

const speedups = CHECKUP_BENCHMARKS.map((bench) => ({
  project: bench.project,
  ...bench.speedup,
}));

const report = () => {
  const runs = [
    run(1, "pull_request", "2026-11-09T00:00:00Z"),
    run(2, "push", "2026-11-02T00:00:00Z"),
  ];
  const result = ciCheckup({
    repository: "acme/<app>",
    isPrivate: false,
    runs,
    jobs: [job(1), job(2)],
    benchmarks: speedups,
  });
  if (result === undefined) throw new Error("no report");
  return reportHtml(result, 12);
};

describe("the checkup report", () => {
  it("escapes what comes from GitHub", () => {
    const html = report();
    expect(html).not.toContain("<app>");
    expect(html).toContain("acme/&#60;app&#62;");
    expect(html).toContain("-scheme &#60;App&#62;");
  });

  it("quotes the measured speedups as recorded, and claims nothing for tests", () => {
    const html = report();
    for (const bench of CHECKUP_BENCHMARKS) {
      expect(html).toContain(`${bench.speedup.median.toFixed(2)}×`);
      expect(html).toContain(`${bench.speedup.min.toFixed(2)}×–${bench.speedup.max.toFixed(2)}×`);
    }
    // A two-round figure is on its card, never in an estimate for someone else's repository.
    for (const bench of BENCHMARKS.filter((candidate) => candidate.method === "same-runner")) {
      expect(html).not.toContain(`${bench.speedup.median.toFixed(2)}× on ${bench.project}`);
    }
    expect(html).toContain("the best case for a cache");
    expect(html).toContain("unknown until the Action’s CI report runs");
    expect(html).toContain("405 s of 431 s (94%)");
    expect(html).toContain("362 s of 569 s (64%, approximate)");
    expect(html).toContain("took 153 s instead of 431 s");
    expect(html).toContain("actions/runs/45091480878");
    expect(html).toContain("public repository: the minutes are time spent waiting");
  });

  it("says when GitHub's hourly limit is used up", () => {
    const html = failureHtml({ reason: "rate-limited" }, "acme/app");
    expect(html).toContain("60 requests an hour");
    expect(html).toContain('role="alert"');
  });

  it("writes durations in minutes and hours", () => {
    expect(duration(95)).toBe("1m 35s");
    expect(duration(3725)).toBe("1h 02m");
  });
});

describe("the site's pointers to the checkup", () => {
  it("lists it in llms.txt and the sitemap, with a Markdown twin", () => {
    expect(llmsTxt()).toContain("https://warmbuild.dev/checkup/");
    expect(llmsTxt()).toContain("ci_checkup");
    expect(sitemapXml()).toContain("<loc>https://warmbuild.dev/checkup/</loc>");
    expect(hasMarkdownTwin("/checkup/")).toBe(true);
  });
});

describe("the checkup form", () => {
  it("never sends the token with the form, even before the script runs", () => {
    const token = page.match(/<input[^>]*id="checkup-token"[^>]*>/)?.[0];
    expect(token).toBeDefined();
    expect(token).not.toMatch(/\sname=/);
  });
});

describe("the change to make", () => {
  const workflow = [
    "jobs:",
    "  build:",
    "    runs-on: macos-26",
    "    steps:",
    "      - uses: actions/checkout@v5",
    "      - run: xcodebuild build -scheme '<App>'",
    "",
  ].join("\n");

  const html = changeHtml(
    checkupChange({
      repository: "acme/app",
      defaultBranch: "main",
      workflows: [{ path: ".github/workflows/ci.yml", text: workflow }],
      missing: [],
      callees: [],
      actions: [],
      selfHostedJobs: 3,
    }),
  );

  it("shows the diff with the added lines marked, and the ways to apply it", () => {
    expect(html).toContain('<span data-line="add">+      - uses: warmbuild/action@v1</span>');
    expect(html).toContain('href="https://github.com/acme/app/edit/main/.github/workflows/ci.yml"');
    expect(html).toContain("Copy the new file");
    expect(html).toContain("Copy the patch");
    expect(html).not.toContain("<App>");
  });

  it("says what it cannot see", () => {
    expect(html).toContain("What the change does not cover");
    expect(html).toContain("3 macOS jobs ran on self-hosted or third-party runners");
  });
});
