import type { ResumedUpstream } from "@cloudflare/workers-oauth-provider";
import { verifyMcpGrant } from "@warmbuild/backend/mcp-grant";
import { Effect, Option, Redacted, Schema } from "effect";
import { HttpServerRequest } from "effect/http";
import { McpConfig } from "../config.ts";
import { webRequest } from "../http.ts";
import { MCP_PATH } from "../server.ts";
import type { McpUser } from "../user.ts";
import { consentPage, expiredPage, failedPage, homePage, redirect } from "./pages.ts";
import { READ_SCOPE, type SignInFailed, signInFailed, withOAuth } from "./request.ts";

// After consent the browser signs in on the dashboard's /auth/mcp, which comes back with a
// short-lived grant signed with the shared secret (packages/backend/src/mcp-grant.ts). The OAuth
// provider binds the consent and the state to this browser, so a grant is no use in any other.

const CallbackQuery = Schema.Struct({
  grant: Schema.optional(Schema.String),
  state: Schema.optional(Schema.String),
});

const showFailure = (error: SignInFailed) => Effect.succeed(failedPage(error.message));

export const showConsent = Effect.gen(function* () {
  const request = yield* webRequest;
  const auth = yield* withOAuth((helpers) => helpers.parseAuthRequest(request));
  const description = yield* withOAuth((helpers) => helpers.describeConsent(auth));
  const consent = yield* withOAuth((helpers) => helpers.beginConsent(auth));
  return consentPage(description, consent.handle, consent.headers);
}).pipe(Effect.catchTag("SignInFailed", showFailure));

// FormData, as a browser may post the consent form urlencoded or multipart.
const readConsentForm = (request: Request) =>
  Effect.tryPromise({ try: () => request.formData(), catch: signInFailed });

const textField = (form: FormData, name: string) =>
  Schema.decodeUnknownOption(Schema.String)(form.get(name)).pipe(Option.getOrElse(() => ""));

const deny = (request: Request, handle: string) =>
  withOAuth((helpers) => helpers.denyConsent(request, handle)).pipe(
    Effect.map((denied) => new Response(null, { status: 302, headers: denied.headers })),
  );

const approve = (request: Request, handle: string) =>
  Effect.gen(function* () {
    const config = yield* McpConfig;
    const approved = yield* withOAuth((helpers) =>
      helpers.approveConsent(request, handle, { scope: [READ_SCOPE] }),
    );
    const upstream = yield* withOAuth((helpers) =>
      helpers.beginUpstream(approved.request, { headers: approved.headers }),
    );
    const state = encodeURIComponent(upstream.state);
    return redirect(`${config.webUrl}/auth/mcp?state=${state}`, upstream.headers);
  });

export const decideConsent = Effect.gen(function* () {
  const request = yield* webRequest;
  const form = yield* readConsentForm(request);
  const handle = textField(form, "handle");
  if (textField(form, "decision") !== "approve") return yield* deny(request, handle);
  return yield* approve(request, handle);
}).pipe(Effect.catchTag("SignInFailed", showFailure));

const readCallbackQuery = HttpServerRequest.schemaSearchParams(CallbackQuery).pipe(
  Effect.orElseSucceed(() => ({ grant: undefined, state: undefined })),
);

const verifyGrant = Effect.gen(function* () {
  const config = yield* McpConfig;
  const query = yield* readCallbackQuery;
  const secret = Redacted.value(config.sessionSecret);
  return yield* Effect.promise(() => verifyMcpGrant(secret, query.grant ?? "", query.state ?? ""));
});

const completeSignIn = (resumed: ResumedUpstream) =>
  Effect.gen(function* () {
    const grant = yield* verifyGrant;
    if (!grant) return expiredPage(resumed.headers);
    const user: McpUser = { userId: grant.userId, login: grant.login, isAdmin: grant.isAdmin };
    const { redirectTo } = yield* withOAuth((helpers) =>
      helpers.completeAuthorization({
        request: resumed.request,
        userId: user.userId,
        metadata: { login: user.login },
        scope: [READ_SCOPE],
        props: user,
      }),
    ).pipe(Effect.orDie);
    return redirect(redirectTo, resumed.headers);
  });

export const finishSignIn = Effect.gen(function* () {
  const request = yield* webRequest;
  const resumed = yield* withOAuth((helpers) => helpers.finishUpstream(request));
  return yield* completeSignIn(resumed);
}).pipe(Effect.catchTag("SignInFailed", showFailure));

export const home = McpConfig.use((config) =>
  Effect.succeed(homePage(config.publicUrl + MCP_PATH, config.webUrl)),
);
