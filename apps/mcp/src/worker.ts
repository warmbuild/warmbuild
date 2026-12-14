import { type OAuthHelpers, OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { D1Client } from "@effect/sql-d1";
import { env } from "cloudflare:workers";
import { ConfigProvider, Context, Effect, Layer, ManagedRuntime } from "effect";
import { HttpRouter } from "effect/http";
import { McpConfig } from "./config.ts";
import { type OAuthKvNamespace, oauthKvNamespace } from "./oauth/kv-namespace.ts";
import { OAuthRequest, READ_SCOPE } from "./oauth/request.ts";
import { Routes } from "./routes.ts";
import { MCP_PATH } from "./server.ts";
import { AppServices } from "./services.ts";

// The OAuth provider reads its storage from env.OAUTH_KV and leaves its helpers on
// env.OAUTH_PROVIDER.
interface ProviderEnv {
  readonly OAUTH_KV: OAuthKvNamespace;
  OAUTH_PROVIDER?: OAuthHelpers;
}

const ACCESS_TOKEN_SECONDS = 60 * 60;
const REFRESH_TOKEN_SECONDS = 30 * 24 * 60 * 60;

const AppLive = AppServices.pipe(
  Layer.provideMerge(D1Client.layer({ db: env.DB }).pipe(Layer.orDie)),
  Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(env))),
);
const runtime = ManagedRuntime.make(AppLive);
const config = runtime.runSync(Effect.service(McpConfig));

// Paths match as written: no case folding, no trailing or doubled slashes.
const EXACT_PATHS = {
  caseSensitive: true,
  ignoreTrailingSlash: false,
  ignoreDuplicateSlashes: false,
};

const app = HttpRouter.toWebHandler(Routes.pipe(Layer.provideMerge(AppLive)), {
  memoMap: runtime.memoMap,
  routerConfig: EXACT_PATHS,
  disableLogger: true,
});

const OAUTH_KV = oauthKvNamespace((effect) => runtime.runPromise(effect));

const helpersOf = (providerEnv: ProviderEnv) => {
  if (!providerEnv.OAUTH_PROVIDER) throw new Error("the OAuth provider left no helpers");
  return providerEnv.OAUTH_PROVIDER;
};

// The provider serves its own endpoints (metadata, /token, /register) and hands every other
// request, with its helpers and the validated token's props, to the router.
const toRouter = {
  fetch: (request: Request, providerEnv: ProviderEnv, ctx: ExecutionContext) =>
    app.handler(
      request,
      Context.make(OAuthRequest, { helpers: helpersOf(providerEnv), props: ctx.props }),
    ),
};

const provider = new OAuthProvider<ProviderEnv>({
  apiRoute: MCP_PATH,
  apiHandler: toRouter,
  defaultHandler: toRouter,
  authorizeEndpoint: "/authorize",
  tokenEndpoint: "/token",
  clientRegistrationEndpoint: "/register",
  scopesSupported: [READ_SCOPE],
  requiredScopes: [READ_SCOPE],
  resourceMetadata: { resource: `${config.publicUrl}${MCP_PATH}`, resource_name: "Warmbuild" },
  clientIdMetadataDocumentEnabled: true,
  accessTokenTTL: ACCESS_TOKEN_SECONDS,
  refreshTokenTTL: REFRESH_TOKEN_SECONDS,
});

export default {
  fetch: (request: Request, _env: unknown, ctx: ExecutionContext) =>
    provider.fetch(request, { OAUTH_KV }, ctx),
};
