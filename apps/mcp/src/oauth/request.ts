import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { Context, Effect, Schema } from "effect";

// The only scope the server offers: every tool reads.
export const READ_SCOPE = "read";

// What the OAuth provider hands the request it passes on (worker.ts): its helpers, and on the
// MCP route the props of the access token it validated.
export class OAuthRequest extends Context.Service<
  OAuthRequest,
  { readonly helpers: OAuthHelpers; readonly props: unknown }
>()("warmbuild/mcp/OAuthRequest") {}

export class SignInFailed extends Schema.TaggedError<SignInFailed>()("SignInFailed", {
  message: Schema.String,
}) {}

export const signInFailed = (error: unknown) =>
  new SignInFailed({ message: error instanceof Error ? error.message : String(error) });

export const withOAuth = <A>(call: (helpers: OAuthHelpers) => Promise<A>) =>
  OAuthRequest.use(({ helpers }) =>
    Effect.tryPromise({
      try: () => call(helpers),
      catch: signInFailed,
    }),
  );
