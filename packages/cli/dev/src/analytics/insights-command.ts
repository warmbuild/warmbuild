import { Effect, Option } from "effect";
import { Command, Flag } from "effect/cli";
import { reportFailure } from "@warmbuild/core/process/command-failure";
import { gitCheckout } from "../linked/repos.ts";
import { formatModules, localAdvice } from "@warmbuild/typecheck/module-local";
import { EXIT_OK } from "@warmbuild/core/process/exit-codes";
import { setExitCode } from "@warmbuild/core/process/signals";
import { githubRepository, repoRoot } from "@warmbuild/selection/git/git";
import { Transport } from "@warmbuild/cas/transport/transport";
import {
  jsonFlag,
  MAX_JOBS_PER_INSIGHTS_REQUEST,
  print,
  repoFlag,
  resolveRepo,
  urlFlag,
  withTransport,
} from "./analytics-api.ts";

interface InsightsFlags {
  readonly repo: Option.Option<string>;
  readonly local: boolean;
  readonly commits: number;
  readonly json: boolean;
  readonly url: Option.Option<string>;
}

const fetchInsights = Effect.fnUntraced(function* (repo: Option.Option<string>) {
  const repository = yield* resolveRepo(repo);
  const transport = yield* Transport;
  return yield* transport.insights(repository, MAX_JOBS_PER_INSIGHTS_REQUEST);
});

const remoteInsights = (options: InsightsFlags) =>
  withTransport(options.url, fetchInsights(options.repo)).pipe(
    Effect.map((insights) => insights ?? null),
  );

type RemoteInsights = Effect.Success<ReturnType<typeof remoteInsights>>;

const printRemoteModules = (remote: NonNullable<RemoteInsights>, asJson: boolean) => {
  const view = remote.modules ?? null;
  const data = { repository: remote.repository, modules: view };
  return print(asJson, data, () => formatModules(remote.repository, view, null, "pull requests"));
};

const repositoryName = Effect.fnUntraced(function* (checkout: string, remote: RemoteInsights) {
  if (remote) return remote.repository;
  const fromOrigin = yield* githubRepository(checkout);
  return fromOrigin ?? checkout;
});

const printLocalModules = Effect.fnUntraced(function* (
  checkout: string,
  remote: RemoteInsights,
  options: InsightsFlags,
) {
  // The checkout answers even when the server did not: this is no failure.
  yield* setExitCode(EXIT_OK);
  const modules = remote?.modules ?? null;
  const compileMs = new Map(
    (modules?.modules ?? []).map((stat) => [stat.target, stat.compileMs] as const),
  );
  const repo = yield* repoRoot(checkout);
  const advice = yield* localAdvice(repo, Math.max(1, options.commits), compileMs);
  const name = yield* repositoryName(checkout, remote);
  const data = { repository: name, modules, local: advice };
  yield* print(options.json, data, () => formatModules(name, modules, advice, "commits"));
});

const runInsights = Effect.fn("runInsights")(
  function* (options: InsightsFlags) {
    const checkout = yield* gitCheckout(process.cwd());
    const remote = yield* remoteInsights(options);
    if (!options.local) {
      if (remote) yield* printRemoteModules(remote, options.json);
      return;
    }
    if (!checkout) {
      yield* reportFailure("--local needs a git checkout");
      return;
    }
    yield* printLocalModules(checkout, remote, options);
  },
  Effect.catchTag("GitError", (error) => reportFailure(error.message)),
);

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
    json: jsonFlag,
    url: urlFlag,
  },
  runInsights,
).pipe(
  Command.withDescription(
    "Which module recompiles most and pulls others with it, and which of its parts could move " +
      "into a package",
  ),
);
