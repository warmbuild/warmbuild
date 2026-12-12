import { jobCacheability } from "@warmbuild/api/Cacheability";
import type { BranchFailures } from "@warmbuild/api/branch-failures";
import type { CiReport } from "@warmbuild/api/CiReport";
import {
  changeText,
  environmentChanges,
  environmentOf,
  hitRateOf,
  type EnvironmentView,
} from "@warmbuild/api/Environment";
import { findings, timeSplit, type Finding } from "@warmbuild/api/Findings";
import { seconds } from "@warmbuild/api/report-figures";
import {
  clock,
  comparedText,
  speedupOf,
  type Speedup,
  type TimedJob,
} from "@warmbuild/api/speedup";
import type { TypecheckBaseline } from "@warmbuild/api/Typecheck";
import { failedTestsMarkdown } from "./failed-tests-summary.ts";
import { typecheckMarkdown } from "@warmbuild/typecheck/summary";

// The job summary: where the time went and what to fix, from this job alone, and how it compares
// with the repository's earlier jobs when the post step could ask.

// What the repository's earlier jobs say, when the post step could ask.
export interface History {
  // Type-check times of the same functions, unchanged, to compare this job's with.
  readonly typecheckBaselines: ReadonlyArray<TypecheckBaseline> | null;
  // What the jobs before this one ran on (Environment.ts).
  readonly environment?: EnvironmentView | null | undefined;
  // Tests that failed on the default branch lately, for the failed tests' lines.
  readonly branchFailures?: BranchFailures | null | undefined;
  // https://github.com/owner/repo, for links to those runs.
  readonly repositoryUrl?: string | null | undefined;
  // The repository's earlier jobs, newest first, for this job's time before the cache.
  readonly earlierJobs?: ReadonlyArray<TimedJob> | null | undefined;
}

const SPLIT_LABELS: Readonly<Record<string, string>> = {
  compile: "Compile",
  cache: "Cache",
  assets: "Asset catalogs",
  link: "Link",
  scripts: "Scripts",
  other: "Other build tasks",
  tests: "Tests",
  waiting: "Waiting (Simulator, teardown)",
  outside: "Outside Xcode",
};
// Rows under half a second would only list rounding.
const MIN_ROW_MS = 500;
// Package resolution under a second is not worth a line.
const MIN_RESOLVE_MS = 1000;
const ITEMS_PER_FINDING = 5;

const sumOf = (values: ReadonlyArray<number>) => values.reduce((total, value) => total + value, 0);

const percent = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);

// Against the jobs before it: a new Xcode, runner image or Simulator runtime, and what it means
// here.
export const environmentNotice = (report: CiReport, history: History | null): string | null => {
  const seen = history?.environment?.seen;
  if (!seen) return null;
  const changes = environmentChanges(seen, environmentOf(report));
  if (changes.length === 0) return null;
  return changeText(changes, {
    xcode: report.job.xcode || null,
    hitRate: hitRateOf(report),
    before: history?.environment?.recentHitRate ?? null,
    testCache: !!report.testCache,
  });
};

const timedJobOf = (report: CiReport): TimedJob => ({
  workflow: report.job.workflow,
  job: report.job.job,
  wallMs: report.finishedAt - report.startedAt,
  cacheHits: sumOf(report.builds.map((build) => build.cacheHits)),
  cacheMisses: sumOf(report.builds.map((build) => build.cacheMisses)),
});

// Which runs "before" is, in the summary's words.
const baselineSource = (jobs: number) => {
  const runs = jobs === 1 ? "the one earlier run" : `the median of ${jobs} earlier runs`;
  return `${runs} of this job that took nothing from the cache (the run that filled it counts)`;
};

const speedupLine = (speedup: Speedup, jobsKnown: boolean): string => {
  switch (speedup.kind) {
    case "compared":
      return `**${comparedText(speedup)}**, against ${baselineSource(speedup.baselineJobs)}.`;
    case "no-baseline":
      if (!jobsKnown) return `${clock(speedup.afterMs)}. Earlier runs were not read, so no before.`;
      return (
        `${clock(speedup.afterMs)}. No before yet: no earlier run of this job compiled without ` +
        "the cache, so there is nothing to compare with."
      );
    case "cold":
      break;
  }
  return (
    `${clock(speedup.wallMs)}, with nothing from the cache: this is a "before" run, and the ` +
    "next runs that hit the cache are compared with it."
  );
};

// This job's time against the same job before the cache, at the top: the figure a reader wants.
const speedupSection = (report: CiReport, history: History | null) => {
  const earlier = history?.earlierJobs;
  const speedup = speedupOf(timedJobOf(report), earlier ?? []);
  if (!speedup) return [];
  return ["### Before → after", "", speedupLine(speedup, earlier != null), ""];
};

const timeTable = (report: CiReport) => {
  const total = report.finishedAt - report.startedAt;
  const rows = Object.entries(timeSplit(report))
    .filter(([, ms]) => ms >= MIN_ROW_MS)
    .map(([kind, ms]) => {
      const label = SPLIT_LABELS[kind] ?? kind;
      return `| ${label} | ${seconds(ms)} | ${percent(ms, total)}% |`;
    });
  return [
    "### Where this job's minutes went",
    "",
    "| | Time | Share |",
    "| --- | ---: | ---: |",
    ...rows,
    `| **Job (from the Warmbuild step)** | **${seconds(total)}** | |`,
    "",
  ];
};

const noticeSection = (report: CiReport, history: History | null) => {
  const notice = environmentNotice(report, history);
  return notice ? [`> [!NOTE]\n> ${notice}`, ""] : [];
};

const notCachedText = (report: CiReport) => {
  const cacheability = jobCacheability(report.builds);
  if (!cacheability || cacheability.uncacheable === 0) return "";
  const compileTasks = cacheability.cacheable + cacheability.uncacheable;
  const share = percent(cacheability.uncacheable, compileTasks);
  const seeFindings = cacheability.reasons.length > 0 ? "; see the findings" : "";
  return (
    ` ${cacheability.uncacheable} of ${compileTasks} compile tasks (${share}%) could not use the ` +
    `cache${seeFindings}.`
  );
};

// What Xcode does for every compile task, hit or miss: plan the Swift modules and scan the
// dependencies of each file. The cache serves neither.
const PLANNING_RULES: ReadonlySet<string> = new Set([
  "SwiftDriver",
  "SwiftDriverJobDiscovery",
  "ScanDependencies",
]);
// The planning line is for builds that came from the cache, where "Compile" would mislead…
const MIN_HIT_RATE_FOR_PLANNING_LINE = 0.8;
// …and only once planning is most of what the Compile row holds.
const MIN_PLANNING_SHARE = 0.5;

const planningTaskMs = (build: CiReport["builds"][number]) =>
  sumOf(build.rules.filter((rule) => PLANNING_RULES.has(rule.rule)).map((rule) => rule.taskMs));

// On a build served from the cache, the Compile row is mostly planning: say so, or a reader takes
// it for compiling that the cache failed to spare.
const planningText = (report: CiReport, hitRate: number) => {
  if (hitRate < MIN_HIT_RATE_FOR_PLANNING_LINE) return "";
  const compileTaskMs = sumOf(report.builds.map((build) => build.categories.compile?.taskMs ?? 0));
  const compileShareMs = sumOf(
    report.builds.map((build) => build.categories.compile?.shareMs ?? 0),
  );
  if (compileTaskMs === 0 || compileShareMs < MIN_ROW_MS) return "";
  const planningShare = Math.min(1, sumOf(report.builds.map(planningTaskMs)) / compileTaskMs);
  if (planningShare < MIN_PLANNING_SHARE) return "";
  return (
    ` About ${seconds(compileShareMs * planningShare)} of the ${seconds(compileShareMs)} under ` +
    "Compile is Xcode planning the Swift modules and scanning dependencies, which it does on " +
    "every build, cached or not."
  );
};

const cacheSection = (report: CiReport) => {
  const hits = sumOf(report.builds.map((build) => build.cacheHits));
  const misses = sumOf(report.builds.map((build) => build.cacheMisses));
  const notCached = notCachedText(report);
  if (hits + misses === 0 && !notCached) return [];
  const rate = percent(hits, hits + misses);
  const planning = hits + misses > 0 ? planningText(report, hits / (hits + misses)) : "";
  const counts = `Xcode compilation cache: ${hits} hits, ${misses} misses (${rate}%).`;
  return [`${counts}${notCached}${planning}`, ""];
};

const packagesSection = (report: CiReport) => {
  const packages = report.packages;
  if (packages?.resolveMs == null || packages.resolveMs < MIN_RESOLVE_MS) return [];
  const fetching = packages.fetchMs
    ? `, ${seconds(packages.fetchMs)} of it fetching and checking out`
    : "";
  const remote = packages.remotePins != null ? ` (${packages.remotePins} remote)` : "";
  return [`Swift packages: resolved in ${seconds(packages.resolveMs)}${fetching}${remote}.`, ""];
};

const testRunLine = (run: CiReport["tests"][number]) => {
  const flaky = run.flaky ? `, ${run.flaky} flaky` : "";
  return (
    `${run.title} on ${run.destination || "?"}: ${run.passed} passed, ${run.failed} failed, ` +
    `${run.skipped} skipped${flaky}; tests ${seconds(run.testMs)}, waiting ` +
    `${seconds(run.waitMs)} before and ${seconds(run.afterMs)} after.`
  );
};

const testsSection = (report: CiReport) =>
  report.tests.length > 0 ? [...report.tests.map(testRunLine), ""] : [];

const failedTestsSection = (report: CiReport, history: History | null) =>
  failedTestsMarkdown(report, {
    failures: history?.branchFailures ?? null,
    repositoryUrl: history?.repositoryUrl ?? null,
  });

const findingLines = (finding: Finding) => {
  const saving = finding.saveMs
    ? ` — fix it and save about ${seconds(finding.saveMs)} per build`
    : "";
  return [
    `- **${finding.title}**${saving}. ${finding.detail} ${finding.fix}`,
    ...finding.items
      .slice(0, ITEMS_PER_FINDING)
      .map((item) => `  - \`${item.name}\`: ${item.value}`),
  ];
};

const findingsSection = (found: ReadonlyArray<Finding>) =>
  found.length > 0 ? ["#### Findings", "", ...found.flatMap(findingLines), ""] : [];

const typecheckSection = (report: CiReport, history: History | null) => {
  const text = typecheckMarkdown(report, history?.typecheckBaselines ?? null);
  return text ? [text] : [];
};

const problemsSection = (report: CiReport) => {
  if (report.problems.length === 0) return [];
  const list = report.problems.map((problem) => `- ${problem}`).join("\n");
  return [`<details><summary>Not read</summary>\n\n${list}\n\n</details>`, ""];
};

export const markdown = (
  report: CiReport,
  found: ReadonlyArray<Finding> = findings([report]),
  history: History | null = null,
): string =>
  [
    ...speedupSection(report, history),
    ...timeTable(report),
    ...noticeSection(report, history),
    ...cacheSection(report),
    ...packagesSection(report),
    ...testsSection(report),
    ...failedTestsSection(report, history),
    ...findingsSection(found),
    ...typecheckSection(report, history),
    ...problemsSection(report),
  ].join("\n");
