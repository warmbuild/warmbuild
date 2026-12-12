import { CSRF_HEADER, WebApi } from "@warmbuild/api";
import { Cause, Effect, Exit, Option } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";

const makeClient = HttpApiClient.make(WebApi, {
  baseUrl: window.location.origin,
  transformClient: HttpClient.mapRequest(HttpClientRequest.setHeader(CSRF_HEADER, "1")),
});

export type Client = Effect.Success<typeof makeClient>;

export class ApiError extends Error {
  constructor(
    message: string,
    readonly tag: string,
    readonly body: unknown,
  ) {
    super(message);
  }
}

export const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

// Under the dev server, `?preview` swaps in fake data (see preview.ts); builds drop this branch.
const client: Effect.Effect<Client, unknown, HttpClient.HttpClient> =
  import.meta.env.DEV && new URLSearchParams(window.location.search).has("preview")
    ? Effect.promise(() => import("./preview/preview.ts")).pipe(
        Effect.flatMap((m) => m.previewClient),
      )
    : makeClient;

export const call = async <A>(f: (client: Client) => Effect.Effect<A, unknown>): Promise<A> => {
  const exit = await Effect.runPromiseExit(
    client.pipe(Effect.flatMap(f), Effect.provide(FetchHttpClient.layer)),
  );
  if (Exit.isSuccess(exit)) return exit.value;
  const failure = Option.getOrUndefined(Cause.findErrorOption(exit.cause)) as
    | { _tag?: string; message?: string }
    | undefined;
  const tag = failure?._tag ?? "Unknown";
  throw new ApiError(failure?.message ?? tag, tag, failure);
};
