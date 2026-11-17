import type { BranchFailure, BranchFailures } from "@warmbuild/api/branch-failures";
import type { CiReport, TestCase } from "@warmbuild/api/CiReport";
import { Array as Arr, pipe } from "effect";

// The job summary's failed and flaky tests: each with whether it also failed on the default branch
// lately, so a red pull request whose failures were already red there needs no investigation, and
// the -only-testing arguments that run only the failed ones again.

// What the default branch says, when the post step could ask.
export interface Attribution {
  readonly failures: BranchFailures | null;
  // https://github.com/owner/repo, for links to the runs; null outside GitHub Actions.
  readonly repositoryUrl: string | null;
}

// A summary is read at a glance; past this many tests the rest are counted, not listed.
const MAX_LISTED = 20;

interface Listed {
  readonly id: string;
  // Failed every run here, or failed and then passed on a retry.
  readonly failed: boolean;
}

const failedEveryRun = (testCase: TestCase) => testCase.result === "Failed";

const passedOnRetry = (testCase: TestCase) =>
  testCase.failures > 0 && testCase.result === "Passed";

const listedAs = (testCase: TestCase, failed: boolean): Listed => ({ id: testCase.id, failed });

// Failed tests first, then flaky ones, each once even when several runs had it.
export const listedTests = (report: CiReport): Array<Listed> => {
  const cases = report.tests.flatMap((run) => run.cases);
  const failed = cases.filter(failedEveryRun).map((testCase) => listedAs(testCase, true));
  const flaky = cases.filter(passedOnRetry).map((testCase) => listedAs(testCase, false));
  return Arr.dedupeWith([...failed, ...flaky], (a, b) => a.id === b.id);
};

const isThisJob = (report: CiReport, failure: BranchFailure) =>
  failure.runId === report.job.runId && failure.runAttempt === report.job.runAttempt;

const runText = (failure: BranchFailure, repositoryUrl: string | null) => {
  const run = `run ${failure.runId}`;
  return repositoryUrl ? `[${run}](${repositoryUrl}/actions/runs/${failure.runId})` : run;
};

const earlierText = (failure: BranchFailure, branch: string, repositoryUrl: string | null) => {
  const retried = failure.passedOnRetry ? ", then passed on retry" : "";
  return `also failed on ${branch} in ${runText(failure, repositoryUrl)}${retried}`;
};

const attributionText = (report: CiReport, id: string, attribution: Attribution) => {
  const failures = attribution.failures;
  if (!failures?.branch) return null;
  const earlier = failures.failures.find(
    (failure) => failure.id === id && !isThisJob(report, failure),
  );
  return earlier ? earlierText(earlier, failures.branch, attribution.repositoryUrl) : null;
};

const testLine = (report: CiReport, test: Listed, attribution: Attribution) => {
  const outcome = test.failed ? "failed" : "passed on retry";
  const earlier = attributionText(report, test.id, attribution);
  return `- \`${test.id}\` ${outcome}${earlier ? `; ${earlier}` : ""}`;
};

const moreLine = (listed: ReadonlyArray<Listed>) =>
  listed.length > MAX_LISTED ? [`- and ${listed.length - MAX_LISTED} more`] : [];

// Single quotes keep a shell from reading the parentheses of Swift Testing names.
const shellQuoted = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`;

// The xcodebuild arguments that run only these tests again.
export const onlyTestingArguments = (ids: ReadonlyArray<string>): string =>
  ids.map((id) => shellQuoted(`-only-testing:${id}`)).join(" ");

const rerunLines = (listed: ReadonlyArray<Listed>) => {
  const failedIds = pipe(
    listed,
    Arr.filter((test) => test.failed),
    Arr.map((test) => test.id),
  );
  if (failedIds.length === 0) return [];
  return [
    "",
    "Run only the failed tests again with these `xcodebuild test` arguments:",
    "",
    "```",
    onlyTestingArguments(failedIds),
    "```",
  ];
};

export const failedTestsMarkdown = (report: CiReport, attribution: Attribution): Array<string> => {
  const listed = listedTests(report);
  if (listed.length === 0) return [];
  return [
    "#### Failed and flaky tests",
    "",
    ...listed.slice(0, MAX_LISTED).map((test) => testLine(report, test, attribution)),
    ...moreLine(listed),
    ...rerunLines(listed),
    "",
  ];
};
