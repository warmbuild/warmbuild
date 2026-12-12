import { Console, Effect, Option } from "effect";
import { Command, Flag } from "effect/cli";
import { builds, reportView } from "./analytics.ts";
import { formatBuilds } from "./analytics-jobs-text.ts";
import { formatFindings, formatReport } from "./analytics-report-text.ts";
import { Transport } from "@warmbuild/cas/transport";
import {
  jsonFlag,
  MAX_JOBS_PER_INSIGHTS_REQUEST,
  print,
  repoFlag,
  resolveRepo,
  urlFlag,
  withTransport,
} from "./analytics-api.ts";
import { insightsCommand } from "./insights-command.ts";
import { whyMissCommand } from "./why-miss-command.ts";

export const buildsCommand = Command.make(
  "builds",
  {
    repo: repoFlag,
    branch: Flag.String("branch").pipe(
      Flag.withDescription("Only jobs on this branch (main or refs/heads/main)"),
      Flag.optional,
    ),
    limit: Flag.Int("limit").pipe(
      Flag.withDescription("At most this many jobs"),
      Flag.withDefault(20),
    ),
    json: jsonFlag,
    url: urlFlag,
  },
  (options) =>
    withTransport(
      options.url,
      Effect.gen(function* () {
        const repository = yield* resolveRepo(options.repo);
        const insights = yield* (yield* Transport).insights(
          repository,
          MAX_JOBS_PER_INSIGHTS_REQUEST,
        );
        const jobs = builds(insights.jobs, {
          branch: Option.getOrUndefined(options.branch),
          limit: Math.max(1, options.limit),
        });
        yield* print(options.json, jobs, () => formatBuilds(insights.repository, jobs));
      }),
    ),
).pipe(Command.withDescription("Recent CI jobs: duration, cache hits and misses, test results"));

const jobIdOrNewest = (job: Option.Option<number>, repo: Option.Option<string>) =>
  Effect.gen(function* () {
    if (Option.isSome(job)) return job.value;
    const repository = yield* resolveRepo(repo);
    const newest = (yield* (yield* Transport).insights(repository, 1)).jobs[0];
    return newest ? newest.id : { repository };
  });

export const reportCommand = Command.make(
  "report",
  {
    repo: repoFlag,
    job: Flag.Int("job").pipe(
      Flag.withDescription("Job id from warmbuild builds (default: the newest)"),
      Flag.optional,
    ),
    json: jsonFlag,
    url: urlFlag,
  },
  (options) =>
    withTransport(
      options.url,
      Effect.gen(function* () {
        const id = yield* jobIdOrNewest(options.job, options.repo);
        if (typeof id !== "number") {
          return yield* Console.log(options.json ? "null" : `${id.repository}: no CI reports yet`);
        }
        const stored = yield* (yield* Transport).ciReportById(id);
        const view = { ...stored, view: reportView(stored) };
        yield* print(options.json, view, () => formatReport(stored));
      }),
    ),
).pipe(
  Command.withDescription(
    "One CI job: where its time went, targets by compile time with cache hits and misses, " +
      "slowest tasks and tests",
  ),
);

export const findingsCommand = Command.make(
  "findings",
  { repo: repoFlag, json: jsonFlag, url: urlFlag },
  (options) =>
    withTransport(
      options.url,
      Effect.gen(function* () {
        const repository = yield* resolveRepo(options.repo);
        const insights = yield* (yield* Transport).insights(repository);
        const data = {
          repository: insights.repository,
          jobs: insights.jobs.length,
          split: insights.split,
          findings: insights.findings,
        };
        yield* print(options.json, data, () => formatFindings(insights));
      }),
    ),
).pipe(
  Command.withDescription("The dashboard's findings for a repository, with estimated time per job"),
);

export const analyticsCommands = [
  buildsCommand,
  reportCommand,
  findingsCommand,
  whyMissCommand,
  insightsCommand,
] as const;
