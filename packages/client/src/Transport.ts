import { readCredentials } from "./Credentials.ts";
import type { CiReport } from "@warmbuild/api/CiReport";
import type { Insights } from "@warmbuild/api/WebApi";
import type { TestKind, TestStat } from "@warmbuild/api/TestStats";
import { CacheApi, type BuildReport, type Credential, Protocol, SessionAuth, type Session, type StoredCiReport, type TestHints, type TestResult } from "@warmbuild/api";
import { Context, Effect, Layer, Redacted, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient, HttpApiMiddleware } from "effect/http-api";

export class TransportError extends Schema.TaggedError<TransportError>()("TransportError", {
  message: Schema.String,
  // The service said no for a while (not approved, over quota, switched off): stop asking.
  unavailable: Schema.Boolean,
}) {}

// One HTTP round trip carrying many operations.
export class Transport extends Context.Service<
  Transport,
  {
    readonly canWrite: Effect.Effect<boolean, TransportError>;
    // The session's tenant, for links to the dashboard.
    readonly tenantId: Effect.Effect<string, TransportError>;
    readonly send: (ops: ReadonlyArray<Protocol.BatchOp>) => Effect.Effect<ReadonlyArray<Protocol.BatchResult>, TransportError>;
    readonly report: (report: BuildReport) => Effect.Effect<void, TransportError>;
    readonly ciReport: (report: CiReport) => Effect.Effect<void, TransportError>;
    // Suites that failed or flaked on the default branch lately; `repository` for token sessions.
    readonly testHints: (repository: string | undefined) => Effect.Effect<TestHints, TransportError>;
    // Earlier passes of test targets by key, for the test-result cache (CI sessions only).
    readonly testResults: (keys: ReadonlyArray<string>) => Effect.Effect<ReadonlyArray<TestResult>, TransportError>;
    // Read-only analytics for the CLI: the dashboard's CI report data.
    readonly repositories: Effect.Effect<ReadonlyArray<{ readonly repository: string; readonly reports: number; readonly lastAt: number }>, TransportError>;
    readonly insights: (repository: string | undefined, limit?: number) => Effect.Effect<Insights, TransportError>;
    readonly ciReportById: (id: number) => Effect.Effect<StoredCiReport, TransportError>;
    readonly tests: (repository: string | undefined, kind: TestKind, limit: number) => Effect.Effect<ReadonlyArray<TestStat>, TransportError>;
  }
>()("warmbuild/Transport") {}

export class CredentialSource extends Context.Service<
  CredentialSource,
  { readonly get: Effect.Effect<Credential, TransportError> }
>()("warmbuild/CredentialSource") {
  // GitHub Actions: an OIDC token for audience `warmbuild` (the job needs `id-token: write`).
  // Elsewhere: WARMBUILD_TOKEN.
  static readonly fromEnv = Layer.succeed(CredentialSource, {
    get: Effect.gen(function* () {
      const url = process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
      const bearer = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
      if (url && bearer) {
        const token = yield* Effect.tryPromise({
          try: async () => {
            const response = await fetch(`${url}&audience=warmbuild`, { headers: { authorization: `Bearer ${bearer}` } });
            if (!response.ok) throw new Error(`OIDC token request ${response.status}`);
            return ((await response.json()) as { value: string }).value;
          },
          catch: (e) => new TransportError({ message: String(e), unavailable: false }),
        });
        return { kind: "oidc", token } as const;
      }
      const apiToken = process.env.WARMBUILD_TOKEN ?? readCredentials()?.token;
      if (apiToken) return { kind: "apiToken", token: apiToken } as const;
      return yield* new TransportError({
        message: "no credentials: run in GitHub Actions with id-token: write, or set WARMBUILD_TOKEN or run warmbuild login",
        unavailable: true,
      });
    }),
  });

  static readonly fixed = (credential: Credential) => Layer.succeed(CredentialSource, { get: Effect.succeed(credential) });
}

const REFRESH_BEFORE = 10 * 60 * 1000;

const toTransportError = (e: unknown): TransportError => {
  const tag = (e as { _tag?: string })?._tag;
  switch (tag) {
    case "NotApproved":
      return new TransportError({ message: "this account is not approved for Warmbuild yet", unavailable: true });
    case "QuotaExceeded":
      return new TransportError({ message: `quota used up: ${(e as { quota: string }).quota}`, unavailable: true });
    case "CacheDisabled":
      return new TransportError({ message: "Warmbuild is switched off", unavailable: true });
    case "Unauthorized":
      return new TransportError({ message: `unauthorized: ${(e as { message: string }).message}`, unavailable: false });
    default:
      return new TransportError({ message: e instanceof Error ? e.message : String((e as { message?: string })?.message ?? e), unavailable: false });
  }
};

// The HTTP transport against the cache API, with the session token kept fresh.
export const httpTransport = (baseUrl: string) =>
  Layer.effect(
    Transport,
    Effect.gen(function* () {
      const credentials = yield* CredentialSource;
      let session: Session | undefined;
      let pending: Promise<Session> | undefined;

      const plain = yield* HttpApiClient.make(CacheApi, {
        transformClient: HttpClient.mapRequest(HttpClientRequest.prependUrl(baseUrl)),
      }).pipe(
        Effect.provide(
          HttpApiMiddleware.layerClient(SessionAuth, ({ next, request }) =>
            next(session ? HttpClientRequest.bearerToken(request, Redacted.make(session.token)) : request),
          ),
        ),
      );

      const fresh = Effect.gen(function* () {
        if (session && session.expiresAt - Date.now() > REFRESH_BEFORE) return session;
        const credential = yield* credentials.get;
        const next = yield* plain.session.exchange({ payload: credential }).pipe(Effect.mapError(toTransportError));
        session = next;
        return next;
      });

      // Concurrent callers share one exchange.
      const current = Effect.suspend(() => {
        if (session && session.expiresAt - Date.now() > REFRESH_BEFORE) return Effect.succeed(session);
        return Effect.tryPromise({
          try: () => (pending ??= Effect.runPromise(fresh).finally(() => (pending = undefined))),
          catch: (e) => (e instanceof TransportError ? e : toTransportError(e)),
        });
      });

      const authorized = <A>(call: Effect.Effect<A, unknown>) =>
        Effect.gen(function* () {
          yield* current;
          return yield* call.pipe(
            Effect.catch((e) => {
              if ((e as { _tag?: string })?._tag !== "Unauthorized") return Effect.fail(e);
              session = undefined;
              return current.pipe(Effect.andThen(call));
            }),
            Effect.mapError(toTransportError),
          );
        });

      return {
        canWrite: current.pipe(Effect.map((s) => s.canWrite)),
        tenantId: current.pipe(Effect.map((s) => s.tenantId)),
        send: (ops) =>
          authorized(plain.cache.batch({ payload: Protocol.encodeBatch(ops) })).pipe(
            Effect.flatMap((bytes) =>
              Effect.try({
                try: () => Protocol.decodeResults(bytes),
                catch: (e) => new TransportError({ message: `bad response: ${String(e)}`, unavailable: false }),
              }),
            ),
            Effect.filterOrFail(
              (results) => results.length === ops.length,
              () => new TransportError({ message: "response does not match the batch", unavailable: false }),
            ),
          ),
        report: (report) => authorized(plain.cache.report({ payload: report })),
        ciReport: (report) => authorized(plain.cache.ciReport({ payload: report })),
        testHints: (repository) => authorized(plain.cache.testHints({ query: { repository } })),
        testResults: (keys) => authorized(plain.cache.testResults({ payload: { keys } })).pipe(Effect.map((r) => r.results)),
        repositories: authorized(plain.cache.repositories()),
        insights: (repository, limit) => authorized(plain.cache.insights({ query: { repository, limit } })),
        ciReportById: (id) => authorized(plain.cache.ciReportById({ params: { id } })),
        tests: (repository, kind, limit) => authorized(plain.cache.tests({ query: { repository, kind, limit } })),
      };
    }),
  ).pipe(Layer.provide(FetchHttpClient.layer));
