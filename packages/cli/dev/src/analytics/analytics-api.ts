import { Console, Effect, Layer, Option } from "effect";
import { Flag } from "effect/cli";
import { reportFailure } from "@warmbuild/core/process/command-failure";
import { readAccount } from "@warmbuild/auth/credentials";
import { gitCheckout } from "../linked/repos.ts";
import { warmbuildUrl } from "@warmbuild/core/environment-variables";
import { githubRepository } from "@warmbuild/selection/git/git";
import { CredentialSource } from "@warmbuild/cas/transport/credential-source";
import { httpTransport } from "@warmbuild/cas/transport/http-transport";
import { Transport, TransportError } from "@warmbuild/cas/transport/transport";

const DEFAULT_URL = "https://cache.warmbuild.dev";
const REQUEST_TIMEOUT = "60 seconds";
export const MAX_JOBS_PER_INSIGHTS_REQUEST = 200;

export const repoFlag = Flag.String("repo").pipe(
  Flag.withDescription("owner/name (default: this checkout's GitHub origin)"),
  Flag.optional,
);
export const jsonFlag = Flag.Boolean("json").pipe(
  Flag.withDefault(false),
  Flag.withDescription("Print JSON"),
);
export const urlFlag = Flag.String("url").pipe(
  Flag.withDescription("Cache API URL"),
  Flag.optional,
);

const errorMessage = (error: unknown) =>
  typeof error === "object" && error !== null && "message" in error
    ? String(error.message)
    : String(error);

export const resolveRepo = Effect.fn("resolveRepo")(function* (repo: Option.Option<string>) {
  if (Option.isSome(repo)) return repo.value;
  const checkout = yield* gitCheckout(process.cwd());
  const found = checkout ? yield* githubRepository(checkout) : undefined;
  if (found) return found;
  const message = "pass --repo owner/name (this directory has no GitHub origin)";
  return yield* new TransportError({ message, unavailable: false });
});

const cacheUrl = Effect.fnUntraced(function* (urlOption: Option.Option<string>) {
  const account = yield* readAccount();
  const fromFlag = Option.getOrUndefined(urlOption);
  if (fromFlag) return fromFlag;
  const fromEnvironment = yield* warmbuildUrl;
  return fromEnvironment || account?.cacheUrl || DEFAULT_URL;
});

const reportTransportFailure = (error: unknown) =>
  Effect.as(reportFailure(errorMessage(error)), undefined);

export const withTransport = Effect.fnUntraced(function* <A, R>(
  urlOption: Option.Option<string>,
  work: Effect.Effect<A, TransportError, R | Transport>,
) {
  const base = yield* cacheUrl(urlOption);
  const transport = httpTransport(base).pipe(Layer.provide(CredentialSource.fromEnv));
  return yield* work.pipe(
    Effect.provide(transport),
    Effect.timeout(REQUEST_TIMEOUT),
    Effect.catch(reportTransportFailure),
  );
});

export const print = (asJson: boolean, data: unknown, lines: () => ReadonlyArray<string>) =>
  Console.log(asJson ? JSON.stringify(data, null, 2) : lines().join("\n"));
