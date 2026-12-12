import type { StoredCiReport } from "@warmbuild/api";
import { Console, Effect, Layer, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import {
  builds,
  formatBuilds,
  formatFindings,
  formatReport,
  formatTargetHistory,
  missingTargets,
  reportView,
  targetHistory,
} from "./analytics.ts";
import { reportFailure } from "@warmbuild/core/command-failure";
import { readAccount } from "@warmbuild/auth/credentials";
import { gitCheckout } from "./dev.ts";
import { warmbuildUrl } from "@warmbuild/core/environment-variables";
import { formatModules, localAdvice } from "@warmbuild/typecheck/module-local";
import { EXIT_OK } from "@warmbuild/core/exit-codes";
import { setExitCode } from "@warmbuild/core/process-signals";
import { githubRepository, repoRoot } from "@warmbuild/selection/git";
import { CredentialSource } from "@warmbuild/cas/credential-source";
import { httpTransport } from "@warmbuild/cas/http-transport";
import { Transport, TransportError } from "@warmbuild/cas/transport";

// Read-only: the login token (or a CI job's session) reads its own account's CI reports. The output
// is short text by default; --json prints the API's data, whose shape is documented in
// docs/dev-cache.md.

const DEFAULT_URL = "https://cache.warmbuild.dev";
// Without a target, why-miss names this many of the newest job's missing targets.
const CANDIDATES = 5;
// Every command is a few requests; a stuck one must not hang the terminal.
const REQUEST_TIMEOUT = "60 seconds";
// Jobs the server returns at most per insights request.
const MAX_JOBS = 200;
// why-miss reads one report per job: a bounded number, a few at a time.
const MAX_COMPARED_JOBS = 50;
const REPORT_CONCURRENCY = 4;

const repoFlag = Flag.String("repo").pipe(
  Flag.withDescription("owner/name (default: this checkout's GitHub origin)"),
  Flag.optional,
);
const json = Flag.Boolean("json").pipe(Flag.withDefault(false), Flag.withDescription("Print JSON"));
const url = Flag.String("url").pipe(Flag.withDescription("Cache API URL"), Flag.optional);

const errorMessage = (error: unknown) =>
  typeof error === "object" && error !== null && "message" in error
    ? String(error.message)
    : String(error);

// --repo, else this checkout's GitHub origin.
const resolveRepo = (repo: Option.Option<string>) =>
  Effect.gen(function* () {
    if (Option.isSome(repo)) return repo.value;
    const checkout = yield* gitCheckout(process.cwd());
    const found = checkout ? yield* githubRepository(checkout) : undefined;
    if (found) return found;
    const message = "pass --repo owner/name (this directory has no GitHub origin)";
    return yield* new TransportError({ message, unavailable: false });
  });

// --url, then WARMBUILD_URL, then the login's cache URL.
const cacheUrl = (urlOption: Option.Option<string>) =>
  Effect.gen(function* () {
    const account = yield* readAccount();
    const fromFlag = Option.getOrUndefined(urlOption);
    return fromFlag || (yield* warmbuildUrl) || account?.cacheUrl || DEFAULT_URL;
  });

// Runs `work` against the API; a failure is printed and sets exit code 1 (and gives undefined).
const withTransport = <A, R>(
  urlOption: Option.Option<string>,
  work: Effect.Effect<A, TransportError, R | Transport>,
) =>
  Effect.gen(function* () {
    const base = yield* cacheUrl(urlOption);
    const transport = httpTransport(base).pipe(Layer.provide(CredentialSource.fromEnv));
    return yield* work.pipe(
      Effect.provide(transport),
      Effect.timeout(REQUEST_TIMEOUT),
      Effect.catch((error) => reportFailure(errorMessage(error)).pipe(Effect.as(undefined))),
    );
  });

const print = (asJson: boolean, data: unknown, lines: () => ReadonlyArray<string>) =>
  Console.log(asJson ? JSON.stringify(data, null, 2) : lines().join("\n"));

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
    json,
    url,
  },
  (options) =>
    withTransport(
      options.url,
      Effect.gen(function* () {
        const repository = yield* resolveRepo(options.repo);
        const insights = yield* (yield* Transport).insights(repository, MAX_JOBS);
        const jobs = builds(insights.jobs, {
          branch: Option.getOrUndefined(options.branch),
          limit: Math.max(1, options.limit),
        });
        yield* print(options.json, jobs, () => formatBuilds(insights.repository, jobs));
      }),
    ),
).pipe(Command.withDescription("Recent CI jobs: duration, cache hits and misses, test results"));

// --job, else the newest job of the repository; undefined when it has none.
const jobId = (job: Option.Option<number>, repo: Option.Option<string>) =>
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
    json,
    url,
  },
  (options) =>
    withTransport(
      options.url,
      Effect.gen(function* () {
        const id = yield* jobId(options.job, options.repo);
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

export const findingsCommand = Command.make("findings", { repo: repoFlag, json, url }, (options) =>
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

export const whyMissCommand = Command.make(
  "why-miss",
  {
    target: Argument.String("target").pipe(
      Argument.withDescription(
        "A build target as warmbuild report lists it (default: the newest job's target whose " +
          "misses cost the most compile time)",
      ),
      Argument.optional,
    ),
    repo: repoFlag,
    jobs: Flag.Int("jobs").pipe(
      Flag.withDescription("How many recent jobs to compare"),
      Flag.withDefault(10),
    ),
    json,
    url,
  },
  (options) =>
    withTransport(
      options.url,
      Effect.gen(function* () {
        const transport = yield* Transport;
        const repository = yield* resolveRepo(options.repo);
        const jobs = Math.min(MAX_COMPARED_JOBS, Math.max(1, options.jobs));
        const insights = yield* transport.insights(repository, jobs);
        const reports = yield* Effect.forEach(
          insights.jobs,
          (job) => transport.ciReportById(job.id),
          { concurrency: REPORT_CONCURRENCY },
        );
        const candidates = candidatesOf(reports);
        const target = Option.getOrUndefined(options.target) ?? candidates[0]?.name;
        if (target === undefined) {
          return yield* printNoMisses(options.json, insights.repository);
        }
        if (Option.isNone(options.target)) yield* announcePick(target, candidates);
        const history = { ...targetHistory(target, reports), candidates };
        yield* print(options.json, history, () =>
          formatTargetHistory(history, insights.repository),
        );
      }),
    ),
).pipe(
  Command.withDescription(
    "A target's cache hits and misses across recent CI jobs, and what differed from the last " +
      "job without misses",
  ),
);

// The newest job's targets that missed, the costliest first.
const candidatesOf = (reports: ReadonlyArray<StoredCiReport>) => {
  const newest = [...reports].sort((a, b) => b.createdAt - a.createdAt)[0];
  if (!newest) return [];
  return missingTargets(newest, CANDIDATES).map((target) => ({
    name: target.name,
    hits: target.cacheHits,
    misses: target.cacheMisses,
    compileMs: target.compileMs,
  }));
};

type Candidate = ReturnType<typeof candidatesOf>[number];

const announcePick = (target: string, candidates: ReadonlyArray<Candidate>) => {
  const others = candidates.slice(1).map((candidate) => candidate.name);
  const then = others.length > 0 ? ` (then ${others.join(", ")})` : "";
  return Console.error(
    `warmbuild: no target given; ${target} missed the most compile time in the newest job${then}`,
  );
};

const printNoMisses = (asJson: boolean, repository: string) => {
  const none = { target: null, jobs: [], lastFullHit: null, changed: [], candidates: [] };
  return print(asJson, none, () => [
    `${repository}: the newest CI job had no cache misses; name a target to see its history`,
  ]);
};

interface InsightsFlags {
  readonly repo: Option.Option<string>;
  readonly local: boolean;
  readonly commits: number;
  readonly json: boolean;
  readonly url: Option.Option<string>;
}

const remoteInsights = (options: InsightsFlags) =>
  withTransport(
    options.url,
    Effect.gen(function* () {
      const repository = yield* resolveRepo(options.repo);
      return yield* (yield* Transport).insights(repository, MAX_JOBS);
    }),
  ).pipe(Effect.map((insights) => insights ?? null));

type RemoteInsights = Effect.Success<ReturnType<typeof remoteInsights>>;

const printRemoteModules = (remote: NonNullable<RemoteInsights>, asJson: boolean) => {
  const view = remote.modules ?? null;
  const data = { repository: remote.repository, modules: view };
  return print(asJson, data, () => formatModules(remote.repository, view, null, "pull requests"));
};

// --local: the splits from this checkout's history; compile times from CI when it answered.
const printLocalModules = (checkout: string, remote: RemoteInsights, options: InsightsFlags) =>
  Effect.gen(function* () {
    // The checkout answers even when the server did not: this is no failure.
    yield* setExitCode(EXIT_OK);
    const modules = remote?.modules ?? null;
    const compileMs = new Map(
      (modules?.modules ?? []).map((stat) => [stat.target, stat.compileMs] as const),
    );
    const repo = yield* repoRoot(checkout);
    const advice = yield* localAdvice(repo, Math.max(1, options.commits), compileMs);
    const name = remote?.repository ?? (yield* githubRepository(checkout)) ?? checkout;
    const data = { repository: name, modules, local: advice };
    yield* print(options.json, data, () => formatModules(name, modules, advice, "commits"));
  });

const runInsights = (options: InsightsFlags) =>
  Effect.gen(function* () {
    const checkout = yield* gitCheckout(process.cwd());
    const remote = yield* remoteInsights(options);
    if (!options.local) {
      if (!remote) return;
      return yield* printRemoteModules(remote, options.json);
    }
    if (!checkout) return yield* reportFailure("--local needs a git checkout");
    yield* printLocalModules(checkout, remote, options);
  }).pipe(Effect.catchTag("GitError", (error) => reportFailure(error.message)));

export const insightsCommand = Command.make(
  "insights",
  {
    repo: repoFlag,
    local: Flag.Boolean("local").pipe(
      Flag.withDefault(false),
      Flag.withDescription(
        "Read the splits from this checkout and its git history " +
          "(compile times still come from CI when signed in)",
      ),
    ),
    commits: Flag.Int("commits").pipe(
      Flag.withDescription("With --local: how many recent commits count as changes"),
      Flag.withDefault(300),
    ),
    json,
    url,
  },
  runInsights,
).pipe(
  Command.withDescription(
    "Which module recompiles most and pulls others with it, and which of its parts could move " +
      "into a package",
  ),
);

export const analyticsCommands = [
  buildsCommand,
  reportCommand,
  findingsCommand,
  whyMissCommand,
  insightsCommand,
] as const;
