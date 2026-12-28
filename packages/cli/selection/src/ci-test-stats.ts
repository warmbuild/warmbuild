import type { TestKind } from "@warmbuild/api/test-stats";
import { Console, Effect, FileSystem, Layer } from "effect";
import { readCredentials } from "@warmbuild/auth/credentials";
import { CredentialSource } from "@warmbuild/cas/transport/credential-source";
import { httpTransport } from "@warmbuild/cas/transport/http-transport";
import { Transport, TransportError } from "@warmbuild/cas/transport/transport";
import { reportFailure } from "@warmbuild/core/process/command-failure";
import {
  githubActionsSet,
  githubRepository as githubRepositoryVariable,
  warmbuildUrl,
} from "@warmbuild/core/environment-variables";
import { githubRepository, repoRoot } from "./git/git.ts";
import { formatTestStats } from "./test-stats.ts";

const DEFAULT_URL = "https://cache.warmbuild.dev";
const STATS_TIMEOUT = "60 seconds";
const HINTS_TIMEOUT = "15 seconds";
const REPOSITORY_NAME = /^[\w-]+\/[\w.-]+$/;

export const errorMessage = (error: unknown) =>
  typeof error === "object" && error !== null && "message" in error
    ? String(error.message)
    : String(error);

const transportLayer = (url: string) =>
  httpTransport(url).pipe(Layer.provide(CredentialSource.fromEnv));

export const cacheUrl = Effect.fn("cacheUrl")(function* (flagUrl: string | undefined) {
  const stored = yield* readCredentials();
  if (flagUrl) return flagUrl;
  const environmentUrl = yield* warmbuildUrl;
  return environmentUrl || stored?.cacheUrl;
});

const askedRepository = Effect.fnUntraced(function* (repo: string) {
  const inCi = yield* githubActionsSet;
  if (inCi) return undefined;
  return yield* githubRepository(repo);
});

const notACheckout = () =>
  new TransportError({
    message: "pass --repo owner/name (this directory is not a git checkout)",
    unavailable: false,
  });

// A directory of that name wins, so `--repo app/ios` still reads a checkout.
const statsRepository = (repoFlag: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const isDirectory = yield* fileSystem.exists(repoFlag);
    if (REPOSITORY_NAME.test(repoFlag) && !isDirectory) return repoFlag;
    const checkout = yield* repoRoot(repoFlag).pipe(Effect.mapError(notACheckout));
    return yield* askedRepository(checkout);
  });

const repositoryFromEnvironment = Effect.fnUntraced(function* () {
  const repository = yield* githubRepositoryVariable;
  return repository ?? "";
});

const printTestStats = Effect.fnUntraced(function* (
  repoFlag: string,
  kind: TestKind,
  limit: number,
  asJson: boolean,
) {
  const repository = yield* statsRepository(repoFlag);
  const inCi = yield* githubActionsSet;
  if (!inCi && !repository) {
    const message = "this checkout has no GitHub origin";
    return yield* new TransportError({ message, unavailable: false });
  }
  const transport = yield* Transport;
  const tests = yield* transport.tests(repository, kind, limit);
  if (asJson) return yield* Console.log(JSON.stringify(tests, null, 2));
  const name = repository ?? (yield* repositoryFromEnvironment());
  return yield* Console.log(formatTestStats(name, kind, tests).join("\n"));
});

export const testStatsOf = Effect.fn("testStatsOf")(
  function* (
    repo: string,
    kind: TestKind,
    limit: number,
    asJson: boolean,
    flagUrl: string | undefined,
  ) {
    const configuredUrl = yield* cacheUrl(flagUrl);
    const url = configuredUrl || DEFAULT_URL;
    const work = printTestStats(repo, kind, limit, asJson);
    return yield* work.pipe(Effect.provide(transportLayer(url)));
  },
  Effect.timeout(STATS_TIMEOUT),
  Effect.catch((error) => reportFailure(errorMessage(error))),
);

const noHints = (error: unknown) =>
  Console.error(`warmbuild: no hints from the default branch (${errorMessage(error)})`).pipe(
    Effect.as(null),
  );

const testHints = Effect.fnUntraced(function* (repo: string) {
  const repository = yield* askedRepository(repo);
  const transport = yield* Transport;
  return yield* transport.testHints(repository);
});

export const defaultBranchHints = Effect.fn("defaultBranchHints")(
  function* (repo: string, url: string) {
    return yield* testHints(repo).pipe(Effect.provide(transportLayer(url)));
  },
  Effect.timeout(HINTS_TIMEOUT),
  Effect.catch(noHints),
);

const noPushes = (error: unknown) =>
  Console.error(`warmbuild: no passing pushes from Warmbuild (${errorMessage(error)})`).pipe(
    Effect.as(null),
  );

const passingPushes = Effect.fnUntraced(function* (repo: string, pr: number) {
  const repository = yield* askedRepository(repo);
  const transport = yield* Transport;
  const hints = yield* transport.testHints(repository, pr);
  return hints.baselines ?? [];
});

export const passingPushesOf = Effect.fn("passingPushesOf")(
  function* (repo: string, url: string, pr: number) {
    return yield* passingPushes(repo, pr).pipe(Effect.provide(transportLayer(url)));
  },
  Effect.timeout(HINTS_TIMEOUT),
  Effect.catch(noPushes),
);
