import { Data, Effect, Ref, Schedule, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

export const GITHUB_API = "https://api.github.com";
const GITHUB_API_VERSION = "2022-11-28";
// GitHub's API answers a large jobs page with a 502 now and then; one more try usually works.
const SERVER_ERROR = 500;
const SERVER_RETRIES = 1;
const RETRY_DELAY = "1 second";
const NOT_FOUND = 404;
const RATE_LIMITED = new Set([403, 429]);
const SECONDS_TO_MS = 1000;
export const CONCURRENT_REQUESTS = 6;

export const CheckupFailure = Schema.Union([
  Schema.Struct({ reason: Schema.Literal("invalid") }),
  Schema.Struct({ reason: Schema.Literal("not-found") }),
  Schema.Struct({
    reason: Schema.Literal("rate-limited"),
    resetAt: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({ reason: Schema.Literal("no-macos") }),
  Schema.Struct({ reason: Schema.Literal("github"), status: Schema.Number }),
]);
export type CheckupFailure = typeof CheckupFailure.Type;

export class CheckupError extends Schema.TaggedError<CheckupError>()("CheckupError", {
  failure: CheckupFailure,
}) {}

class ServerBusy extends Data.TaggedError("ServerBusy")<{
  readonly response: HttpClientResponse.HttpClientResponse;
}> {}

export interface GitHubAccess {
  readonly token?: string;
}

export const authorization = (access: GitHubAccess) =>
  access.token ? { authorization: `Bearer ${access.token}` } : {};

const apiHeaders = (access: GitHubAccess) => ({
  accept: "application/vnd.github+json",
  "x-github-api-version": GITHUB_API_VERSION,
  ...authorization(access),
});

const rateLimited = (response: HttpClientResponse.HttpClientResponse) =>
  RATE_LIMITED.has(response.status) && response.headers["x-ratelimit-remaining"] === "0";

const resetTime = (response: HttpClientResponse.HttpClientResponse) => {
  const reset = Number(response.headers["x-ratelimit-reset"]);
  if (!Number.isFinite(reset) || reset <= 0) return undefined;
  return new Date(reset * SECONDS_TO_MS).toISOString();
};

const failureOf = (response: HttpClientResponse.HttpClientResponse): CheckupFailure => {
  if (rateLimited(response)) {
    const resetAt = resetTime(response);
    return resetAt === undefined ? { reason: "rate-limited" } : { reason: "rate-limited", resetAt };
  }
  if (response.status === NOT_FOUND) return { reason: "not-found" };
  return { reason: "github", status: response.status };
};

const remainingOf = (response: HttpClientResponse.HttpClientResponse) => {
  const header = response.headers["x-ratelimit-remaining"];
  return header === undefined ? undefined : Number(header);
};

const getOnce = Effect.fnUntraced(function* (
  http: HttpClient.HttpClient,
  url: string,
  headers: Record<string, string>,
) {
  const response = yield* http.get(url, { headers });
  if (response.status >= SERVER_ERROR) return yield* new ServerBusy({ response });
  return response;
});

const isServerBusy = (error: unknown) => error instanceof ServerBusy;

// A server error is retried; when the retries run out, its response is the answer.
export const getWithRetry = (
  http: HttpClient.HttpClient,
  url: string,
  headers: Record<string, string>,
) =>
  getOnce(http, url, headers).pipe(
    Effect.retry({
      schedule: Schedule.spaced(RETRY_DELAY),
      times: SERVER_RETRIES,
      while: isServerBusy,
    }),
    Effect.catchTag("ServerBusy", (busy) => Effect.succeed(busy.response)),
  );

export const makeGitHubApi = Effect.fnUntraced(function* (access: GitHubAccess) {
  const http = yield* HttpClient.HttpClient;
  const remaining = yield* Ref.make<number | undefined>(undefined);

  const getJson = Effect.fnUntraced(function* <S extends Schema.Top>(path: string, schema: S) {
    const response = yield* getWithRetry(http, `${GITHUB_API}${path}`, apiHeaders(access));
    const left = remainingOf(response);
    if (left !== undefined) yield* Ref.set(remaining, left);
    if (response.status < 200 || response.status >= 300) {
      return yield* new CheckupError({ failure: failureOf(response) });
    }
    return yield* HttpClientResponse.schemaBodyJson(schema)(response);
  });

  return { getJson, remaining: Ref.get(remaining) };
});

export type GitHubApi = Effect.Success<ReturnType<typeof makeGitHubApi>>;
