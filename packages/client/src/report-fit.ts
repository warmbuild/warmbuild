import { type CiReport, MAX_REPORT_BYTES } from "@warmbuild/api/CiReport";
import type { Crash } from "@warmbuild/api/Crashes";

// Drops detail from a CI report until it fits the upload limit, the least useful detail first.

// Crash texts are the largest part of a report; the first crashes keep theirs longest.
const CRASH_TEXTS_KEPT = 2;
// What a build keeps when it has to shrink: its slowest tasks, rules, targets and type-check
// entries.
const SLOW_TASKS_KEPT = 10;
const RULES_KEPT = 20;
const TARGETS_KEPT = 30;
const TYPECHECK_KEPT = 30;
const TEST_CASES_KEPT = 20;
// The last builds and test runs of the job, and the first catalogs.
const RUNS_KEPT = 5;
const CATALOGS_KEPT = 10;
const MODULES_KEPT = 3;
const CANDIDATES_KEPT = 6;

const fits = (report: CiReport) => Buffer.byteLength(JSON.stringify(report)) <= MAX_REPORT_BYTES;

const withoutText = ({ text: _text, ...crash }: Crash): Crash => crash;

const hasCrashTexts = (report: CiReport) => report.crashes?.some((crash) => crash.text) ?? false;

const crashTextsOfFirstOnly = (report: CiReport): CiReport => {
  if (!hasCrashTexts(report)) return report;
  const crashes = report.crashes!.map((crash, index) =>
    index < CRASH_TEXTS_KEPT ? crash : withoutText(crash),
  );
  return { ...report, crashes };
};

const noCrashTexts = (report: CiReport): CiReport => {
  if (!hasCrashTexts(report)) return report;
  return { ...report, crashes: report.crashes!.map(withoutText) };
};

const fewerBuildDetails = (report: CiReport): CiReport => ({
  ...report,
  builds: report.builds.map((build) => ({
    ...build,
    slowTasks: build.slowTasks.slice(0, SLOW_TASKS_KEPT),
    rules: build.rules.slice(0, RULES_KEPT),
    targets: build.targets.slice(0, TARGETS_KEPT),
    ...(build.typecheck ? { typecheck: build.typecheck.slice(0, TYPECHECK_KEPT) } : {}),
  })),
});

const fewerTestCases = (report: CiReport): CiReport => ({
  ...report,
  tests: report.tests.map((run) => ({ ...run, cases: run.cases.slice(0, TEST_CASES_KEPT) })),
});

const fewerRuns = (report: CiReport): CiReport => ({
  ...report,
  builds: report.builds.slice(-RUNS_KEPT),
  tests: report.tests.slice(-RUNS_KEPT),
  catalogs: report.catalogs.slice(0, CATALOGS_KEPT),
});

const fewerModules = (report: CiReport): CiReport => ({
  ...report,
  modules: report.modules
    ? report.modules
        .slice(0, MODULES_KEPT)
        .map((module) => ({ ...module, candidates: module.candidates.slice(0, CANDIDATES_KEPT) }))
    : null,
});

const noSelection = (report: CiReport): CiReport =>
  report.selection ? { ...report, selection: null } : report;

const REDUCTIONS: ReadonlyArray<(report: CiReport) => CiReport> = [
  crashTextsOfFirstOnly,
  noCrashTexts,
  fewerBuildDetails,
  fewerTestCases,
  fewerRuns,
  fewerModules,
  noSelection,
];

export const fit = (report: CiReport): CiReport => {
  let fitted = report;
  for (const reduce of REDUCTIONS) {
    if (fits(fitted)) return fitted;
    fitted = reduce(fitted);
  }
  return fitted;
};
