import { Console, Effect, Layer, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { builds, formatBuilds, formatFindings, formatReport, formatTargetHistory, reportView, targetHistory } from "./Analytics.ts";
import { readAccount } from "./Credentials.ts";
import { gitCheckout } from "./Dev.ts";
import { githubRepository, repoRoot } from "./selection/Git.ts";
import { formatModules, localAdvice } from "./modules/Local.ts";
import { CredentialSource, httpTransport, Transport, TransportError } from "./Transport.ts";

const DEFAULT_URL = "https://cache.warmbuild.dev";

// Read-only: the login token (or a CI job's session) reads its own account's CI reports. The output
// is short text by default; --json prints the API's data, whose shape is documented in
// docs/dev-cache.md.

const repoFlag = Flag.String("repo").pipe(Flag.withDescription("owner/name (default: this checkout's GitHub origin)"), Flag.optional);
const json = Flag.Boolean("json").pipe(Flag.withDefault(false), Flag.withDescription("Print JSON"));
const url = Flag.String("url").pipe(Flag.withDescription("Cache API URL"), Flag.optional);

const resolveRepo = (repo: Option.Option<string>) =>
  Effect.gen(function* () {
    if (Option.isSome(repo)) return repo.value;
    const checkout = yield* gitCheckout(process.cwd());
    const found = checkout ? githubRepository(checkout) : undefined;
    if (!found) return yield* new TransportError({ message: "pass --repo owner/name (this directory has no GitHub origin)", unavailable: false });
    return found;
  });

const withTransport = <A, R>(urlOption: Option.Option<string>, work: Effect.Effect<A, TransportError, R | Transport>) =>
  Effect.gen(function* () {
  const account = yield* readAccount();
  const base = Option.getOrUndefined(urlOption) || process.env.WARMBUILD_URL || account?.cacheUrl || DEFAULT_URL;
  return yield* work.pipe(
    Effect.provide(httpTransport(base).pipe(Layer.provide(CredentialSource.fromEnv))),
    Effect.timeout("60 seconds"),
    Effect.catch((e) =>
      Effect.gen(function* () {
        yield* Console.error(`warmbuild: ${"message" in e ? e.message : String(e)}`);
        process.exitCode = 1;
      }),
    ),
  );
  });

const print = (asJson: boolean, data: unknown, lines: () => ReadonlyArray<string>) =>
  Console.log(asJson ? JSON.stringify(data, null, 2) : lines().join("\n"));

export const buildsCommand = Command.make(
  "builds",
  {
    repo: repoFlag,
    branch: Flag.String("branch").pipe(Flag.withDescription("Only jobs on this branch (main or refs/heads/main)"), Flag.optional),
    limit: Flag.Int("limit").pipe(Flag.withDescription("At most this many jobs"), Flag.withDefault(20)),
    json,
    url,
  },
  (o) =>
    withTransport(
      o.url,
      Effect.gen(function* () {
        const repository = yield* resolveRepo(o.repo);
        const insights = yield* (yield* Transport).insights(repository, 200);
        const jobs = builds(insights.jobs, { branch: Option.getOrUndefined(o.branch), limit: Math.max(1, o.limit) });
        yield* print(o.json, jobs, () => formatBuilds(insights.repository, jobs));
      }),
    ),
).pipe(Command.withDescription("Recent CI jobs: duration, cache hits and misses, test results"));

export const reportCommand = Command.make(
  "report",
  {
    repo: repoFlag,
    job: Flag.Int("job").pipe(Flag.withDescription("Job id from warmbuild builds (default: the newest)"), Flag.optional),
    json,
    url,
  },
  (o) =>
    withTransport(
      o.url,
      Effect.gen(function* () {
        const transport = yield* Transport;
        let id: number;
        if (Option.isSome(o.job)) id = o.job.value;
        else {
          const repository = yield* resolveRepo(o.repo);
          const newest = (yield* transport.insights(repository, 1)).jobs[0];
          if (!newest) return yield* Console.log(o.json ? "null" : `${repository}: no CI reports yet`);
          id = newest.id;
        }
        const stored = yield* transport.ciReportById(id);
        yield* print(o.json, { ...stored, view: reportView(stored) }, () => formatReport(stored));
      }),
    ),
).pipe(Command.withDescription("One CI job: where its time went, targets by compile time with cache hits and misses, slowest tasks and tests"));

export const findingsCommand = Command.make("findings", { repo: repoFlag, json, url }, (o) =>
  withTransport(
    o.url,
    Effect.gen(function* () {
      const repository = yield* resolveRepo(o.repo);
      const insights = yield* (yield* Transport).insights(repository);
      yield* print(o.json, { repository: insights.repository, jobs: insights.jobs.length, split: insights.split, findings: insights.findings }, () => formatFindings(insights));
    }),
  ),
).pipe(Command.withDescription("The dashboard's findings for a repository, with estimated time per job"));

export const whyMissCommand = Command.make(
  "why-miss",
  {
    target: Argument.String("target"),
    repo: repoFlag,
    jobs: Flag.Int("jobs").pipe(Flag.withDescription("How many recent jobs to compare"), Flag.withDefault(10)),
    json,
    url,
  },
  (o) =>
    withTransport(
      o.url,
      Effect.gen(function* () {
        const transport = yield* Transport;
        const repository = yield* resolveRepo(o.repo);
        const insights = yield* transport.insights(repository, Math.min(50, Math.max(1, o.jobs)));
        const reports = yield* Effect.forEach(insights.jobs, (j) => transport.ciReportById(j.id), { concurrency: 4 });
        const history = targetHistory(o.target, reports);
        yield* print(o.json, history, () => formatTargetHistory(history, insights.repository));
      }),
    ),
).pipe(Command.withDescription("A target's cache hits and misses across recent CI jobs, and what differed from the last job without misses"));

export const insightsCommand = Command.make(
  "insights",
  {
    repo: repoFlag,
    local: Flag.Boolean("local").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Read the splits from this checkout and its git history (compile times still come from CI when signed in)"),
    ),
    commits: Flag.Int("commits").pipe(Flag.withDescription("With --local: how many recent commits count as changes"), Flag.withDefault(300)),
    json,
    url,
  },
  (o) =>
    Effect.gen(function* () {
      const checkout = yield* gitCheckout(process.cwd());
      const remote = yield* withTransport(
        o.url,
        Effect.gen(function* () {
          const repository = yield* resolveRepo(o.repo);
          return yield* (yield* Transport).insights(repository, 200);
        }),
      ).pipe(Effect.map((x) => x ?? null));
      if (!o.local) {
        if (!remote) return;
        const view = remote.modules ?? null;
        return yield* print(o.json, { repository: remote.repository, modules: view }, () => formatModules(remote.repository, view, null, "pull requests"));
      }
      if (!checkout) return yield* Effect.sync(() => (process.stderr.write("warmbuild: --local needs a git checkout\n"), (process.exitCode = 1)));
      process.exitCode = 0;
      const compileMs = new Map((remote?.modules?.modules ?? []).map((m) => [m.target, m.compileMs] as const));
      const advice = localAdvice(repoRoot(checkout), Math.max(1, o.commits), compileMs);
      const name = remote?.repository ?? githubRepository(checkout) ?? checkout;
      yield* print(o.json, { repository: name, modules: remote?.modules ?? null, local: advice }, () => formatModules(name, remote?.modules ?? null, advice, "commits"));
    }),
).pipe(Command.withDescription("Which module recompiles most and pulls others with it, and which of its parts could move into a package"));

export const analyticsCommands = [buildsCommand, reportCommand, findingsCommand, whyMissCommand, insightsCommand] as const;
