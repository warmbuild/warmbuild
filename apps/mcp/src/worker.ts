import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { env as bindings } from "cloudflare:workers";
import { authorize } from "./authorize.ts";
import type { Env, McpUser } from "./env.ts";
import { d1OAuthStore } from "./oauth-store.ts";
import { makeMcp, MCP_PATH } from "./server.ts";

const env = bindings as unknown as Env;
const mcp = makeMcp(env);
const store = d1OAuthStore(env.DB);
// The provider reads its storage as env.OAUTH_KV; it gets the D1 store (OAuthStore.ts).
const withStore = <E extends object>(workerEnv: E) =>
  ({ ...workerEnv, OAUTH_KV: store }) as E & Env;

// OAuth 2.1 for MCP clients (discovery, dynamic registration, PKCE, tokens in D1) around the MCP
// endpoint; the provider passes the signed-in user to the endpoint as `ctx.props`.
const provider = new OAuthProvider<Env>({
  apiRoute: MCP_PATH,
  apiHandler: {
    fetch: (request, _env, ctx) =>
      mcp.handle(request, (ctx as ExecutionContext & { props: McpUser }).props),
  },
  defaultHandler: { fetch: (request, workerEnv) => authorize(request as Request, workerEnv) },
  authorizeEndpoint: "/authorize",
  tokenEndpoint: "/token",
  clientRegistrationEndpoint: "/register",
  scopesSupported: ["read"],
  requiredScopes: ["read"],
  resourceMetadata: { resource: `${env.PUBLIC_URL}${MCP_PATH}`, resource_name: "Warmbuild" },
  clientIdMetadataDocumentEnabled: true,
  accessTokenTTL: 60 * 60,
  refreshTokenTTL: 30 * 24 * 60 * 60,
});

export default {
  fetch: (request: Request, workerEnv: Env, ctx: ExecutionContext) =>
    provider.fetch(request, withStore(workerEnv), ctx),
};
