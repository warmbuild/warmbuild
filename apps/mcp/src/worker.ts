import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { env as bindings } from "cloudflare:workers";
import { authorize } from "./Authorize.ts";
import type { Env, McpUser } from "./env.ts";
import { makeMcp, MCP_PATH } from "./Server.ts";

const env = bindings as unknown as Env;
const mcp = makeMcp(env);

// OAuth 2.1 for MCP clients (discovery, dynamic registration, PKCE, tokens in OAUTH_KV) around the
// MCP endpoint; the provider passes the signed-in user to the endpoint as `ctx.props`.
export default new OAuthProvider<Env>({
  apiRoute: MCP_PATH,
  apiHandler: { fetch: (request, _env, ctx) => mcp.handle(request, (ctx as ExecutionContext & { props: McpUser }).props) },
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
