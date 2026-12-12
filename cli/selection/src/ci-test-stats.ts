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

export const cacheUrl = (flagUrl: string | undefined) =>
  Effect.gen(function* () {
    const stored = yield* readCredentials();
    return flagUrl || (yield* warmbuildUrl) || stored?.cacheUrl;
  });

const askedRepository = (repo: string) =>
  Effect.gen(function* () {
    if (yield* githubActionsSet) return undefined;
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

const printTestStats = (repoFlag: string, kind: TestKind, limit: number, asJson: boolean) =>
  Effect.gen(function* () {
    const repository = yield* statsRepository(repoFlag);
    const inCi = yield* githubActionsSet;
    if (!inCi && !repository) {
      const message = "this checkout has no GitHub origin";
      return yield* new TransportError({ message, unavailable: false });
    }
    const tests = yield* (yield* Transport).tests(repository, kind, limit);
    if (asJson) return yield* Console.log(JSON.stringify(tests, null, 2));
    const name = repository ?? (yield* githubRepositoryVariable) ?? "";
    yield* Console.log(formatTestStats(name, kind, tests).join("\n"));
  });

export const testStatsOf = (
  repo: string,
  kind: TestKind,
  limit: number,
  asJson: boolean,
  flagUrl: string | undefined,
) =>
  Effect.gen(function* () {
    const url = (yield* cacheUrl(flagUrl)) || DEFAULT_URL;
    const work = printTestStats(repo, kind, limit, asJson);
    return yield* work.pipe(Effect.provide(transportLayer(url)));
  }).pipe(
    Effect.timeout(STATS_TIMEOUT),
    Effect.catch((error) => reportFailure(errorMessage(error))),
  );

export const defaultBranchHints = (repo: string, url: string) =>
  Effect.gen(function* () {
    const repository = yield* askedRepository(repo);
    return yield* (yield* Transport).testHints(repository);
  }).pipe(
    Effect.provide(transportLayer(url)),
    Effect.timeout(HINTS_TIMEOUT),
    Effect.catch((error) =>
      Console.error(`warmbuild: no hints from the default branch (${errorMessage(error)})`).pipe(
        Effect.as(null),
      ),
    ),
  );
