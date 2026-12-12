import type { StoredCiReport } from "@warmbuild/api";
import type { FindingView, Insights } from "@warmbuild/api/web-api-insights";
import { reportView, type TargetTotals } from "./analytics.ts";
import {
  type Cell,
  cells,
  day,
  duration,
  formatSplit,
  padLeft,
  plural,
  rate,
  shortRef,
} from "./analytics-table.ts";

const SHOWN_SLOW = 10;
const SHOWN_ITEMS = 8;

type ReportView = ReturnType<typeof reportView>;

const jobHeadline = (view: ReportView) => {
  const job = view.job;
  const pr = job.pr ? ` #${job.pr}` : "";
  return (
    `${view.repository} job ${view.id}: ${job.workflow}/${job.job} on ${shortRef(job.ref)} ` +
    `(${job.sha.slice(0, 8)}, ${job.event}${pr}), ${day(view.createdAt)} UTC`
  );
};

const cacheLine = (cache: NonNullable<ReportView["cache"]>) =>
  `Cache: ${cache.hits} hits, ${cache.misses} misses (${rate(cache.hits, cache.misses)}), ` +
  `${(cache.bytesDown / 1e6).toFixed(1)} MB down`;

const TARGETS_HEAD: ReadonlyArray<Cell> = [
  ["target", 32],
  ["compile", 12, "right"],
  ["hits", 6, "right"],
  ["misses", 6, "right"],
  ["rate", 5, "right"],
];

const targetRow = (target: TargetTotals) =>
  cells([
    [target.name.slice(0, 32), 32],
    [duration(target.compileMs), 12, "right"],
    [String(target.cacheHits), 6, "right"],
    [String(target.cacheMisses), 6, "right"],
    [rate(target.cacheHits, target.cacheMisses), 5, "right"],
  ]);

const targetLines = (view: ReportView) =>
  view.targets.length ? ["", cells(TARGETS_HEAD), ...view.targets.map(targetRow)] : [];

const slowTaskLine = (task: ReportView["slowTasks"][number]) =>
  `  ${padLeft(duration(task.ms), 10)}  ${task.rule} ${task.item} (${task.target})`;

const slowTaskLines = (view: ReportView) => {
  if (!view.slowTasks.length) return [];
  const tasks = view.slowTasks.slice(0, SHOWN_SLOW);
  return ["", "Slowest tasks:", ...tasks.map(slowTaskLine)];
};

const testRunLines = (view: ReportView) =>
  view.tests.flatMap((t) => [
    "",
    `Tests ${t.title} on ${t.destination}: ${t.passed} passed, ${t.failed} failed, ` +
      `${t.flaky} flaky, ${t.skipped} skipped, ${duration(t.wallMs)}`,
  ]);

const slowTestLine = (test: ReportView["slowTests"][number]) =>
  `  ${padLeft(duration(test.ms), 10)}  ${test.id} (${test.result})`;

const slowTestLines = (view: ReportView) => {
  if (!view.slowTests.length) return [];
  const tests = view.slowTests.slice(0, SHOWN_SLOW);
  return ["Slowest tests:", ...tests.map(slowTestLine)];
};

export const formatReport = (stored: StoredCiReport) => {
  const view = reportView(stored);
  const split = formatSplit(view.categories);
  return [
    jobHeadline(view),
    `Xcode ${view.job.xcode || "?"}, runner ${view.job.runner || "?"}, ${duration(view.wallMs)}`,
    ...(view.cache ? [cacheLine(view.cache)] : []),
    ...(split ? [`Build time: ${split}`] : []),
    ...targetLines(view),
    ...slowTaskLines(view),
    ...testRunLines(view),
    ...slowTestLines(view),
  ];
};

const findingLines = (finding: FindingView) => {
  const saves = finding.saveMs ? ` (estimated ${duration(finding.saveMs)} per job)` : "";
  return [
    "",
    `${finding.title}${saves}`,
    `  ${finding.detail}`,
    ...(finding.fix ? [`  Fix: ${finding.fix}`] : []),
    ...finding.items.slice(0, SHOWN_ITEMS).map((item) => `  - ${item.name}: ${item.value}`),
  ];
};

export const formatFindings = (insights: Insights) => {
  const jobs = insights.jobs.length;
  if (insights.findings.length === 0) {
    return [`${insights.repository}: no findings over the last ${jobs} jobs`];
  }
  const count = plural(insights.findings.length, "finding");
  const split = formatSplit(insights.split);
  return [
    `${insights.repository}: ${count} over the last ${jobs} jobs`,
    ...(split ? [`Median job: ${split}`] : []),
    ...(insights.findings as ReadonlyArray<FindingView>).flatMap(findingLines),
  ];
};
