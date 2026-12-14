import { checkupChange } from "@warmbuild/api/checkup/change";
import { ciCheckup, PRICE_SOURCE, type Checkup } from "@warmbuild/api/checkup/checkup";
import {
  type CheckupData,
  type CheckupFailure,
  CheckupError,
  fetchCheckupData,
} from "@warmbuild/api/checkup/fetch";
import {
  BENCH_REPO,
  CHECKUP_BENCHMARKS,
  TEST_COMPILE_RUN,
  TEST_COMPILE_SHARES,
  TEST_STEP_WARM,
} from "@warmbuild/content/benchmarks";
import { Effect, Schema } from "effect";
import { Tool } from "effect/ai";
import { ToolError } from "../access.ts";
import { readOnly } from "./annotations.ts";

// Unauthenticated, from the Worker's shared address: fewer runs than the page's 30, so one call
// costs at most 1 + 1 + 6 + 15 = 23 of the 60 requests an hour GitHub allows per address.
const LIMITS = { runs: 15, workflows: 6, runPages: 1 } as const;
// GitHub's API refuses requests without a User-Agent; Workers send none.
const USER_AGENT = "warmbuild-ci-checkup";

const SPEEDUPS = CHECKUP_BENCHMARKS.map((bench) => ({
  project: bench.project,
  ...bench.speedup,
}));

const changeFor = (data: CheckupData, report: NonNullable<Checkup>) => {
  const change = checkupChange({
    repository: data.repository,
    defaultBranch: data.onDefaultBranch.branch,
    workflows: data.onDefaultBranch.workflows,
    missing: data.onDefaultBranch.missing,
    callees: data.onDefaultBranch.callees,
    actions: data.onDefaultBranch.actions,
    selfHostedJobs:
      report.minutes.runners.find((runner) => runner.kind === "self-hosted")?.jobs ?? 0,
  });
  return {
    actionRef: change.actionRef,
    defaultBranch: change.defaultBranch,
    files: change.files.map(({ path, patch, editUrl, jobs }) => ({ path, patch, editUrl, jobs })),
    unknowns: change.unknowns,
  };
};

export const CiCheckup = readOnly(
  Tool.make("ci_checkup", {
    description:
      "A free checkup of a public iOS or macOS repository's GitHub Actions, no Warmbuild install " +
      "needed: from its newest runs of the workflows that run on macOS, the macOS minutes a week " +
      "and their cost at GitHub's per-minute prices (standard runners are free in public " +
      "repositories, so there the minutes are waiting time), time by kind of step (runner setup, " +
      "checkout, Xcode select, dependencies, build, test, lint, upload, other), the 10 slowest " +
      "steps with median and p90 seconds, time to feedback on pull requests, re-attempted runs, " +
      "failures by kind of step, and what Warmbuild's measured fresh-runner speedups would mean " +
      "for build steps; `change` holds the patches that add the Warmbuild step to the macOS " +
      "workflows on the default branch, with what they do not cover " +
      "(test steps: unknown for this repository until the Action's CI report " +
      "runs; testCompileSeen lists what one bench run measured on two other projects).",
    parameters: Schema.Struct({
      repository: Schema.String.annotate({ description: "Public GitHub repository, owner/name" }),
    }),
    success: Schema.Record(Schema.String, Schema.Unknown),
    failure: ToolError,
  }),
  "open",
);

const failureMessage = (failure: CheckupFailure, repository: string) => {
  switch (failure.reason) {
    case "invalid":
      return `"${repository}" is not owner/name`;
    case "not-found":
      return `GitHub has no public repository ${repository} (private ones are not supported here)`;
    case "rate-limited":
      return "GitHub's hourly limit for unauthenticated requests is used up; try again later";
    case "no-macos":
      return `none of ${repository}'s recent workflow runs had a job on macOS`;
    case "github":
      return `GitHub answered ${failure.status}; try again`;
  }
};

const toToolError = (repository: string) => (error: unknown) =>
  new ToolError({
    message:
      error instanceof CheckupError
        ? failureMessage(error.failure, repository)
        : "GitHub could not be reached; try again",
  });

const withUserAgent: typeof fetch = (input, init) => {
  const headers = new Headers(init?.headers);
  headers.set("user-agent", USER_AGENT);
  return fetch(input, { ...init, headers });
};

export const runCiCheckup = ({ repository }: { readonly repository: string }) =>
  Effect.gen(function* () {
    // fetchCheckupData is shared with the checkup page, so it takes `fetch` and returns a Promise.
    const data = yield* Effect.tryPromise({
      try: () => fetchCheckupData(repository, { ...LIMITS, fetch: withUserAgent }),
      catch: toToolError(repository),
    });
    const report = ciCheckup({ ...data, benchmarks: SPEEDUPS });
    if (report === undefined) {
      return yield* new ToolError({ message: failureMessage({ reason: "no-macos" }, repository) });
    }
    return {
      ...report,
      change: changeFor(data, report),
      testCompileSeen: {
        note: "Measured on other projects, not this repository.",
        run: TEST_COMPILE_RUN,
        shares: TEST_COMPILE_SHARES,
        warmTestStep: TEST_STEP_WARM,
      },
      sources: { prices: PRICE_SOURCE, benchmarks: BENCH_REPO },
      page: `https://warmbuild.dev/checkup/?repo=${report.repository}`,
    };
  });
