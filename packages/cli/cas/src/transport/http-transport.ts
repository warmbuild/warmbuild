import { CacheApi, type BuildReport, Protocol, SessionAuth, type Session } from "@warmbuild/api";
import type { CiReport } from "@warmbuild/api/ci-report/ci-report";
import type { TestKind } from "@warmbuild/api/test-stats";
import { Effect, Layer, Redacted, Semaphore } from "effect";
import { NodeHttpClient } from "@effect/platform-node";
import { HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient, HttpApiMiddleware } from "effect/http-api";
import { CredentialSource } from "./credential-source.ts";
import { errorTag, toTransportError, Transport, TransportError } from "./transport.ts";

const REFRESH_BEFORE_MS = 10 * 60 * 1000;

const isFresh = (session: Session | undefined): session is Session =>
  session !== undefined && session.expiresAt - Date.now() > REFRESH_BEFORE_MS;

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

    // Checked again under the lock: whoever waited on it finds the session the first one made.
    const current = Effect.suspend(() => {
      if (isFresh(session)) return Effect.succeed(session);
      const refresh = Effect.suspend(() => (isFresh(session) ? Effect.succeed(session) : exchange));
      return exchangeLock.withPermits(1)(refresh);
    });

    const authorized = <A>(call: Effect.Effect<A, unknown>) =>
      Effect.gen(function* () {
        yield* current;
        const retryUnauthorized = (error: unknown) => {
          if (errorTag(error) !== "Unauthorized") return Effect.fail(error);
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
      testHints: (repository: string | undefined, pr?: number) =>
        authorized(api.cache.testHints({ query: { repository, pr } })),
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

export const httpTransport = (baseUrl: string) =>
  Layer.effect(Transport, makeHttpTransport(baseUrl)).pipe(Layer.provide(batchHttpClient));

export const environmentTransport = (baseUrl: string) =>
  httpTransport(baseUrl).pipe(Layer.provide(CredentialSource.fromEnv));
