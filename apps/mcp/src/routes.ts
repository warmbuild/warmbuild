import { Effect, Layer, Schema } from "effect";
import { webRequest, webRoute } from "./http.ts";
import { decideConsent, finishSignIn, home, showConsent } from "./oauth/authorize.ts";
import { notFound } from "./oauth/pages.ts";
import { OAuthRequest } from "./oauth/request.ts";
import { MCP_PATH } from "./server.ts";
import { mcpResponse } from "./session.ts";
import { McpUser } from "./user.ts";

// The OAuth provider only lets a request with a valid access token reach the MCP route.
const signedInUser = OAuthRequest.use(({ props }) =>
  Schema.decodeUnknownEffect(McpUser)(props).pipe(Effect.orDie),
);

const mcp = Effect.gen(function* () {
  const request = yield* webRequest;
  const user = yield* signedInUser;
  return yield* mcpResponse(request, user);
});

export const Routes = Layer.mergeAll(
  // Also matches the bare path: the provider passes on the MCP path and everything below it.
  webRoute("*", `${MCP_PATH}/*`, mcp),
  webRoute("GET", "/authorize", showConsent),
  webRoute("POST", "/authorize", decideConsent),
  webRoute("GET", "/callback", finishSignIn),
  webRoute("GET", "/", home),
  webRoute("*", "/*", Effect.sync(notFound)),
);
