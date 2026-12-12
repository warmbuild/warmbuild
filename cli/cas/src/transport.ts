import {
  CacheApi,
  type BuildReport,
  type Credential,
  Protocol,
  SessionAuth,
  type Session,
  type StoredCiReport,
  type TestHints,
  type TestResult,
} from "@warmbuild/api";
import type { BranchFailures } from "@warmbuild/api/branch-failures";
import type { CiReport } from "@warmbuild/api/CiReport";
import type { TestKind, TestStat } from "@warmbuild/api/TestStats";
import type { Insights } from "@warmbuild/api/web-api-insights";
import { Context, Effect, FileSystem, Layer, Path, Redacted, Schema, Semaphore } from "effect";
import { NodeHttpClient } from "@effect/platform-node";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient, HttpApiMiddleware } from "effect/http-api";
import { readCredentials, SecretStore } from "@warmbuild/auth/credentials";
import { oidcRequestToken, oidcRequestUrl, warmbuildToken } from "@warmbuild/core/environment-variables";
import { FailureReason } from "./stats.ts";

export class TransportError extends Schema.TaggedError<TransportError>()("TransportError", {
  message: Schema.String,
  // The service said no for a while (not approved, over quota, switched off): stop asking.
  unavailable: Schema.Boolean,
  // Set for every failed request; absent for errors that are no request (a missing --repo).
  reason: Schema.optional(FailureReason),
}) {}

export interface RepositorySummary {
  readonly repository: string;
  readonly reports: number;
  readonly lastAt: number;
}

// One HTTP round trip carrying many operations.
export class Transport extends Context.Service<
  Transport,
  {
    readonly canWrite: Effect.Effect<boolean, TransportError>;
    // The session's tenant, for links to the dashboard.
    readonly tenantId: Effect.Effect<string, TransportError>;
    readonly send: (
      ops: ReadonlyArray<Protocol.BatchOp>,
    ) => Effect.Effect<ReadonlyArray<Protocol.BatchResult>, TransportError>;
    readonly report: (report: BuildReport) => Effect.Effect<void, TransportError>;
    readonly ciReport: (report: CiReport) => Effect.Effect<void, TransportError>;
    // Suites that failed or flaked on the default branch lately; `repository` for token sessions.
    readonly testHints: (
      repository: string | undefined,
    ) => Effect.Effect<TestHints, TransportError>;
    // Tests that failed on the default branch lately; `branch` names it when the server cannot
    // ask GitHub, `repository` for token sessions.
    readonly branchFailures: (
      repository: string | undefined,
      branch: string | undefined,
    ) => Effect.Effect<BranchFailures, TransportError>;
    // Earlier passes of test targets by key, for the test-result cache (CI sessions only).
    readonly testResults: (
      keys: ReadonlyArray<string>,
    ) => Effect.Effect<ReadonlyArray<TestResult>, TransportError>;
    // Read-only analytics for the CLI: the dashboard's CI report data.
    readonly repositories: Effect.Effect<ReadonlyArray<RepositorySummary>, TransportError>;
    readonly insights: (
      repository: string | undefined,
      limit?: number,
    ) => Effect.Effect<Insights, TransportError>;
    readonly ciReportById: (id: number) => Effect.Effect<StoredCiReport, TransportError>;
    readonly tests: (
      repository: string | undefined,
      kind: TestKind,
      limit: number,
    ) => Effect.Effect<ReadonlyArray<TestStat>, TransportError>;
  }
>()("warmbuild/Transport") {}

const OidcToken = Schema.Struct({ value: Schema.String });

const NO_CREDENTIALS =
  "no credentials: run in GitHub Actions with id-token: write, or set WARMBUILD_TOKEN or run " +
  "warmbuild login";

// GitHub Actions' OIDC token for audience `warmbuild` (the job needs `id-token: write`).
const requestOidcToken = (client: HttpClient.HttpClient, url: string, bearer: string) =>
  Effect.gen(function* () {
    const request = HttpClientRequest.get(`${url}&audience=warmbuild`).pipe(
      HttpClientRequest.bearerToken(bearer),
    );
    const response = yield* client.execute(request);
    if (response.status < 200 || response.status >= 300) {
      return yield* Effect.fail(new Error(`OIDC token request ${response.status}`));
    }
    const body = yield* Schema.decodeUnknownEffect(OidcToken)(yield* response.json);
    return body.value;
  }).pipe(
    Effect.mapError(
      (error) =>
        new TransportError({ message: String(error), unavailable: false, reason: "token" }),
    ),
  );

const credentialFromEnvironment = (client: HttpClient.HttpClient) =>
  Effect.gen(function* () {
    const url = yield* oidcRequestUrl;
    const bearer = yield* oidcRequestToken;
    if (url && bearer) {
      const token = yield* requestOidcToken(client, url, bearer);
      return { kind: "oidc", token } as const;
    }
    const environmentToken = yield* warmbuildToken;
    const apiToken = environmentToken ?? (yield* readCredentials())?.token;
    if (apiToken) return { kind: "apiToken", token: apiToken } as const;
    return yield* new TransportError({
      message: NO_CREDENTIALS,
      unavailable: true,
      reason: "token",
    });
  });

export class CredentialSource extends Context.Service<
  CredentialSource,
  { readonly get: Effect.Effect<Credential, TransportError> }
>()("warmbuild/CredentialSource") {
  // GitHub Actions: an OIDC token for audience `warmbuild` (the job needs `id-token: write`).
  // Elsewhere: WARMBUILD_TOKEN, else the token `warmbuild login` stored.
  static readonly fromEnv = Layer.effect(
    CredentialSource,
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      const services = yield* Effect.context<SecretStore | FileSystem.FileSystem | Path.Path>();
      return { get: credentialFromEnvironment(client).pipe(Effect.provide(services)) };
    }),
  ).pipe(Layer.provide([FetchHttpClient.layer, SecretStore.layer]));

  static readonly fixed = (credential: Credential) =>
    Layer.succeed(CredentialSource, { get: Effect.succeed(credential) });
}

// A session is exchanged again when it has less than this left, so no request carries a token
// that expires on the way.
const REFRESH_BEFORE_MS = 10 * 60 * 1000;

const isFresh = (session: Session | undefined): session is Session =>
  session !== undefined && session.expiresAt - Date.now() > REFRESH_BEFORE_MS;

const tagOf = (error: unknown) => (error as { _tag?: string })?._tag;

const messageOf = (error: unknown) =>
  error instanceof Error
    ? error.message
    : String((error as { message?: string })?.message ?? error);

// The HTTP client's failures: no answer (offline, DNS, refused) is the network's, a request it
// could not encode is the key's, an answer it could not take is the server's.
const httpClientReason = (error: unknown): FailureReason => {
  const reason = tagOf((error as { reason?: unknown }).reason);
  if (reason === "TransportError" || reason === "InvalidUrlError") return "network";
  if (reason === "EncodeError") return "key";
  return "server";
};

// Every failure of a call to the API, with its reason.
export const toTransportError = (error: unknown): TransportError => {
  switch (tagOf(error)) {
    case "TransportError":
      return error as TransportError;
    case "NotApproved":
      return new TransportError({
        message: "this account is not approved for Warmbuild yet",
        unavailable: true,
        reason: "account",
      });
    case "QuotaExceeded":
      return new TransportError({
        message: `quota used up: ${(error as { quota: string }).quota}`,
        unavailable: true,
        reason: "account",
      });
    case "CacheDisabled":
      return new TransportError({
        message: "Warmbuild is switched off",
        unavailable: true,
        reason: "account",
      });
    case "Unauthorized":
      return new TransportError({
        message: `unauthorized: ${messageOf(error)}`,
        unavailable: false,
        reason: "token",
      });
    case "BadBatch":
      return new TransportError({
        message: `rejected: ${messageOf(error)}`,
        unavailable: false,
        reason: "key",
      });
    case "HttpClientError":
      return new TransportError({
        message: messageOf(error),
        unavailable: false,
        reason: httpClientReason(error),
      });
    default:
      return new TransportError({
        message: messageOf(error),
        unavailable: false,
        reason: "server",
      });
  }
};

const decodeBatchResults = (bytes: Uint8Array) =>
  Effect.try({
    try: () => Protocol.decodeResults(bytes),
    catch: (error) =>
      new TransportError({
        message: `bad response: ${String(error)}`,
        unavailable: false,
        reason: "server",
      }),
  });

const makeHttpTransport = (baseUrl: string) =>
  Effect.gen(function* () {
    const credentials = yield* CredentialSource;
    const exchangeLock = yield* Semaphore.make(1);
    let session: Session | undefined;

    const api = yield* HttpApiClient.make(CacheApi, {
      transformClient: HttpClient.mapRequest(HttpClientRequest.prependUrl(baseUrl)),
    }).pipe(
      Effect.provide(
        HttpApiMiddleware.layerClient(SessionAuth, ({ next, request }) =>
          next(
            session
              ? HttpClientRequest.bearerToken(request, Redacted.make(session.token))
              : request,
          ),
        ),
      ),
    );

    const exchange = Effect.gen(function* () {
      const credential = yield* credentials.get;
      const next = yield* api.session
        .exchange({ payload: credential })
        .pipe(Effect.mapError(toTransportError));
      session = next;
      return next;
    });

    // Concurrent callers share one exchange: whoever waited on the lock finds the fresh session.
    const current = Effect.suspend(() => {
      if (isFresh(session)) return Effect.succeed(session);
      const refresh = Effect.suspend(() => (isFresh(session) ? Effect.succeed(session) : exchange));
      return exchangeLock.withPermits(1)(refresh);
    });

    // A call with a valid session; an Unauthorized answer (a revoked session) exchanges once more.
    const authorized = <A>(call: Effect.Effect<A, unknown>) =>
      Effect.gen(function* () {
        yield* current;
        const retryUnauthorized = (error: unknown) => {
          if (tagOf(error) !== "Unauthorized") return Effect.fail(error);
          session = undefined;
          return current.pipe(Effect.andThen(call));
        };
        return yield* call.pipe(Effect.catch(retryUnauthorized), Effect.mapError(toTransportError));
      });

    const send = (ops: ReadonlyArray<Protocol.BatchOp>) =>
      authorized(api.cache.batch({ payload: Protocol.encodeBatch(ops) })).pipe(
        Effect.flatMap(decodeBatchResults),
        Effect.filterOrFail(
          (results) => results.length === ops.length,
          () =>
            new TransportError({
              message: "response does not match the batch",
              unavailable: false,
              reason: "server",
            }),
        ),
      );

    return {
      canWrite: current.pipe(Effect.map((active) => active.canWrite)),
      tenantId: current.pipe(Effect.map((active) => active.tenantId)),
      send,
      report: (report: BuildReport) => authorized(api.cache.report({ payload: report })),
      ciReport: (report: CiReport) => authorized(api.cache.ciReport({ payload: report })),
      testHints: (repository: string | undefined) =>
        authorized(api.cache.testHints({ query: { repository } })),
      branchFailures: (repository: string | undefined, branch: string | undefined) =>
        authorized(api.cache.branchFailures({ query: { repository, branch } })),
      testResults: (keys: ReadonlyArray<string>) =>
        authorized(api.cache.testResults({ payload: { keys } })).pipe(
          Effect.map((response) => response.results),
        ),
      repositories: authorized(api.cache.repositories()),
      insights: (repository: string | undefined, limit?: number) =>
        authorized(api.cache.insights({ query: { repository, limit } })),
      ciReportById: (id: number) => authorized(api.cache.ciReportById({ params: { id } })),
      tests: (repository: string | undefined, kind: TestKind, limit: number) =>
        authorized(api.cache.tests({ query: { repository, kind, limit } })),
    };
  });

// node:https rather than fetch: a build downloads gigabytes through this client, and fetch
// spends about twice the CPU per byte on its web streams.
const batchHttpClient = NodeHttpClient.layerNodeHttpOptions({ keepAlive: true });

// The HTTP transport against the cache API, with the session token kept fresh.
export const httpTransport = (baseUrl: string) =>
  Layer.effect(Transport, makeHttpTransport(baseUrl)).pipe(Layer.provide(batchHttpClient));

// The transport for this environment's credentials (OIDC in GitHub Actions, else a token).
export const environmentTransport = (baseUrl: string) =>
  httpTransport(baseUrl).pipe(Layer.provide(CredentialSource.fromEnv));
