import { CiReports } from "@warmbuild/backend/ci-reports";
import { TestKinds } from "@warmbuild/api/test-stats";
import { Effect, Schema } from "effect";
import { Tool, Toolkit } from "effect/ai";
import { Access, CurrentUser, ToolError } from "./access.ts";
import { CiCheckup, runCiCheckup } from "./ci-checkup-tool.ts";
import {
  cacheMissView,
  ciReportView,
  insightsView,
  pickReport,
  selectionView,
  testsView,
} from "./views.ts";

// The read routes the CLI uses (/v1/repositories, /v1/insights, /v1/ci-reports/:id, /v1/tests), as
// MCP tools for agents without a shell, plus ci_checkup, which reads a public repository's runs
// from GitHub. Every tool reads; none writes.

// Jobs the dashboard and the CLI look back over; filters by branch or PR look further.
const INSIGHT_JOBS = 60;
const SEARCH_JOBS = 200;

const Repository = Schema.String.annotate({ description: "GitHub repository, owner/name" });
const Result = Schema.Record(Schema.String, Schema.Unknown);

const readOnly = <T extends Tool.Any>(tool: T): T =>
  tool
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.OpenWorld, false) as T;

export const ListRepositories = readOnly(
  Tool.make("list_repositories", {
    description:
      "Repositories with Warmbuild CI reports you can read (your accounts, and repositories shared with you), newest report first: repository, account, reports, lastReportAt.",
    parameters: Tool.EmptyParams,
    success: Schema.Struct({ repositories: Schema.Array(Result) }),
    failure: ToolError,
    dependencies: [CurrentUser],
  }),
);

export const LatestCiReport = readOnly(
  Tool.make("latest_ci_report", {
    description:
      "The newest CI job report of a repository, optionally for a branch or pull request (or one job by jobId): where the job's minutes went (timeSec by kind of work), Xcode compilation cache hits and misses, targets by compile time, slowest tasks, test results with failed and flaky tests, and the repository's top findings with the fix. `timeSec` splits the job's wall time in seconds: compile, cache (tasks the compilation cache served), link, assets, scripts (Run Script phases), other build work, tests (running them), waiting (for the Simulator before and after tests) and outside (checkout, dependencies and every step outside xcodebuild).",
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

export const WhyCacheMiss = readOnly(
  Tool.make("why_cache_miss", {
    description:
      "Why a build target missed the compilation cache: its hits and misses over recent CI jobs, the last job without misses, which of Xcode, runner, ref, event and commit changed since, and a verdict. Without a target, picks the newest job's target with the most misses and lists the other candidates.",
    parameters: Schema.Struct({
      repository: Repository,
      target: Schema.optional(
        Schema.String.annotate({ description: "Target name as latest_ci_report lists it" }),
      ),
      jobs: Schema.optional(
        Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 })).annotate({
          description: "Recent jobs to compare (default 10)",
        }),
      ),
    }),
    success: Result,
    failure: ToolError,
    dependencies: [CurrentUser],
  }),
);

export const Tests = readOnly(
  Tool.make("tests", {
    description:
      "Tests over a repository's recent CI jobs: slow (by median duration), flaky (passed on a retry in a job, or failed in some jobs and passed in others, as build_insights counts them) or failing (failed every run of at least one job; a test can be both flaky and failing). Each test has `jobs`, `flakyJobs` (passed on a retry) and `failedJobs` (failed every run). Reports keep only each run's slowest, failed and flaky tests, so `jobs` counts the jobs where the test was one of those.",
    parameters: Schema.Struct({
      repository: Repository,
      kind: Schema.Literals(TestKinds),
      limit: Schema.optional(
        Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 })).annotate({
          description: "At most this many (default 10)",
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

export const PrTestSelection = readOnly(
  Tool.make("pr_test_selection", {
    description:
      "The tests Warmbuild's test selection ran for a pull request (its newest selecting job) and why: whether everything ran and the reason, the changed files count, selected and total tests, the selected targets and suites, and default-branch failures this selection skipped.",
    parameters: Schema.Struct({
      repository: Repository,
      pr: Schema.Int.annotate({ description: "Pull request number" }),
    }),
    success: Result,
    failure: ToolError,
    dependencies: [CurrentUser],
  }),
);

export const BuildInsights = readOnly(
  Tool.make("build_insights", {
    description:
      "A repository's CI over its recent jobs: the median job's time by kind of work (medianJobSec, the same kinds as latest_ci_report's timeSec), cache hit rate, findings (what to fix, with estimated seconds saved per job), and what test selection and the test-result cache saved.",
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

const readFailed = () =>
  new ToolError({ message: "Warmbuild could not read the reports, try again" });

export const ToolsLive = WarmbuildTools.toLayer(
  Effect.gen(function* () {
    const access = yield* Access;
    const reports = yield* CiReports;

    const recent = (repository: string, limit: number) =>
      Effect.gen(function* () {
        const user = yield* CurrentUser;
        const tenantId = yield* access.tenantOf(user, repository);
        // Reports keep GitHub's spelling of the name; agents may not.
        const known = (yield* reports
          .repositories(tenantId)
          .pipe(Effect.mapError(readFailed))).find(
          (r) => r.repository.toLowerCase() === repository.toLowerCase(),
        );
        if (!known)
          return yield* new ToolError({
            message: `${repository} has no Warmbuild CI reports yet (list_repositories shows the ones that do)`,
          });
        return yield* reports
          .recent(tenantId, known.repository, limit)
          .pipe(Effect.mapError(readFailed));
      });

    return {
      list_repositories: () =>
        Effect.gen(function* () {
          const user = yield* CurrentUser;
          const tenants = yield* access.tenants(user);
          const perTenant = yield* Effect.forEach(
            tenants,
            (t) =>
              reports.repositories(t.id).pipe(
                Effect.mapError(readFailed),
                Effect.map((repos) =>
                  repos
                    .filter(
                      (r) =>
                        t.repositories === null ||
                        t.repositories.includes(r.repository.toLowerCase()),
                    )
                    .map((r) => ({
                      repository: r.repository,
                      account: t.login,
                      reports: r.reports,
                      lastReportAt: new Date(r.lastAt).toISOString(),
                    })),
                ),
              ),
            { concurrency: 4 },
          );
          return {
            repositories: perTenant
              .flat()
              .sort((a, b) => b.lastReportAt.localeCompare(a.lastReportAt)),
          };
        }),
      latest_ci_report: ({ repository, branch, pr, jobId }) =>
        Effect.gen(function* () {
          const filtered = branch !== undefined || pr !== undefined || jobId !== undefined;
          const rows = yield* recent(repository, filtered ? SEARCH_JOBS : INSIGHT_JOBS);
          const stored = pickReport(rows, { branch, pr, jobId });
          if (!stored) {
            const what = [
              jobId !== undefined && `job ${jobId}`,
              branch !== undefined && `branch ${branch}`,
              pr !== undefined && `PR #${pr}`,
            ]
              .filter(Boolean)
              .join(", ");
            return yield* new ToolError({
              message: `no CI report for ${what} in ${repository}'s last ${rows.length} jobs`,
            });
          }
          return ciReportView(stored, rows.slice(0, INSIGHT_JOBS));
        }),
      why_cache_miss: ({ repository, target, jobs }) =>
        recent(repository, jobs ?? 10).pipe(
          Effect.map((rows) => cacheMissView(rows, target, jobs ?? 10)),
        ),
      tests: ({ repository, kind, limit }) =>
        recent(repository, INSIGHT_JOBS).pipe(
          Effect.map((rows) => ({
            repository: rows[0]!.repository,
            kind,
            tests: testsView(rows, kind, limit ?? 10),
          })),
        ),
      pr_test_selection: ({ repository, pr }) =>
        Effect.gen(function* () {
          const rows = yield* recent(repository, SEARCH_JOBS);
          const view = selectionView(rows, pr);
          if (!view)
            return yield* new ToolError({
              message: `no job with test selection for PR #${pr} in ${repository}'s last ${rows.length} jobs (selection runs when the Action has select-tests: true)`,
            });
          return view;
        }),
      build_insights: ({ repository }) =>
        recent(repository, INSIGHT_JOBS).pipe(
          Effect.map((rows) => insightsView(rows[0]!.repository, rows)),
        ),
      ci_checkup: runCiCheckup,
    };
  }),
);
