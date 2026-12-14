import { TestKinds } from "@warmbuild/api/test-stats";
import { Schema } from "effect";
import { Tool, Toolkit } from "effect/ai";
import { ToolError } from "../access.ts";
import { CurrentUser } from "../user.ts";
import { readOnly } from "./annotations.ts";
import { CiCheckup } from "./ci-checkup.ts";

export const DEFAULT_MISS_JOBS = 10;
export const DEFAULT_TEST_LIMIT = 10;
// Keeps a result small enough for an agent's context.
const MAX_MISS_JOBS = 50;
const MAX_TEST_LIMIT = 50;

const Repository = Schema.String.annotate({ description: "GitHub repository, owner/name" });
const Result = Schema.Record(Schema.String, Schema.Unknown);

const ListRepositories = readOnly(
  Tool.make("list_repositories", {
    description:
      "Repositories with Warmbuild CI reports you can read (your accounts, and repositories " +
      "shared with you), newest report first: repository, account, reports, lastReportAt.",
    parameters: Tool.EmptyParams,
    success: Schema.Struct({ repositories: Schema.Array(Result) }),
    failure: ToolError,
    dependencies: [CurrentUser],
  }),
);

const LatestCiReport = readOnly(
  Tool.make("latest_ci_report", {
    description:
      "The newest CI job report of a repository, optionally for a branch or pull request (or " +
      "one job by jobId): where the job's minutes went (timeSec by kind of work), Xcode " +
      "compilation cache hits and misses, targets by compile time, slowest tasks, test results " +
      "with failed and flaky tests, and the repository's top findings with the fix. `timeSec` " +
      "splits the job's wall time in seconds: compile, cache (tasks the compilation cache " +
      "served), link, assets, scripts (Run Script phases), other build work, tests (running " +
      "them), waiting (for the Simulator before and after tests) and outside (checkout, " +
      "dependencies and every step outside xcodebuild).",
    parameters: Schema.Struct({
      repository: Repository,
      branch: Schema.optional(
        Schema.String.annotate({ description: "Branch name (main) or ref (refs/heads/main)" }),
      ),
      pr: Schema.optional(Schema.Int.annotate({ description: "Pull request number" })),
      jobId: Schema.optional(
        Schema.Int.annotate({ description: "A job id from an earlier result" }),
      ),
    }),
    success: Result,
    failure: ToolError,
    dependencies: [CurrentUser],
  }),
);

const WhyCacheMiss = readOnly(
  Tool.make("why_cache_miss", {
    description:
      "Why a build target missed the compilation cache: its hits and misses over recent CI " +
      "jobs, the last job without misses, which of Xcode, runner, ref, event and commit " +
      "changed since, and a verdict. Without a target, picks the newest job's target with the " +
      "most misses and lists the other candidates.",
    parameters: Schema.Struct({
      repository: Repository,
      target: Schema.optional(
        Schema.String.annotate({ description: "Target name as latest_ci_report lists it" }),
      ),
      jobs: Schema.optional(
        Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX_MISS_JOBS })).annotate({
          description: `Recent jobs to compare (default ${DEFAULT_MISS_JOBS})`,
        }),
      ),
    }),
    success: Result,
    failure: ToolError,
    dependencies: [CurrentUser],
  }),
);

const Tests = readOnly(
  Tool.make("tests", {
    description:
      "Tests over a repository's recent CI jobs: slow (by median duration), flaky (passed on a " +
      "retry in a job, or failed in some jobs and passed in others, as build_insights counts " +
      "them) or failing (failed every run of at least one job; a test can be both flaky and " +
      "failing). Each test has `jobs`, `flakyJobs` (passed on a retry) and `failedJobs` " +
      "(failed every run). Reports keep only each run's slowest, failed and flaky tests, so " +
      "`jobs` counts the jobs where the test was one of those.",
    parameters: Schema.Struct({
      repository: Repository,
      kind: Schema.Literals(TestKinds),
      limit: Schema.optional(
        Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX_TEST_LIMIT })).annotate({
          description: `At most this many (default ${DEFAULT_TEST_LIMIT})`,
        }),
      ),
    }),
    success: Schema.Struct({
      repository: Schema.String,
      kind: Schema.String,
      tests: Schema.Array(Result),
    }),
    failure: ToolError,
    dependencies: [CurrentUser],
  }),
);

const PrTestSelection = readOnly(
  Tool.make("pr_test_selection", {
    description:
      "The tests Warmbuild's test selection ran for a pull request (its newest selecting job) " +
      "and why: whether everything ran and the reason, the changed files count, selected and " +
      "total tests, the selected targets and suites, and default-branch failures this " +
      "selection skipped.",
    parameters: Schema.Struct({
      repository: Repository,
      pr: Schema.Int.annotate({ description: "Pull request number" }),
    }),
    success: Result,
    failure: ToolError,
    dependencies: [CurrentUser],
  }),
);

const BuildInsights = readOnly(
  Tool.make("build_insights", {
    description:
      "A repository's CI over its recent jobs: the median job's time by kind of work " +
      "(medianJobSec, the same kinds as latest_ci_report's timeSec), cache hit rate, findings " +
      "(what to fix, with estimated seconds saved per job), and what test selection and the " +
      "test-result cache saved.",
    parameters: Schema.Struct({ repository: Repository }),
    success: Result,
    failure: ToolError,
    dependencies: [CurrentUser],
  }),
);

export const WarmbuildTools = Toolkit.make(
  ListRepositories,
  LatestCiReport,
  WhyCacheMiss,
  Tests,
  PrTestSelection,
  BuildInsights,
  CiCheckup,
);
