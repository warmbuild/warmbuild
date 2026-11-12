import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";

// Must match the bindings `alchemy.run.ts` gives the Mcp Worker.
export interface Env {
  readonly DB: D1Database;
  // Clients, grants and tokens of the OAuth provider: the D1 store from OAuthStore.ts, set in worker.ts.
  readonly OAUTH_KV: KVNamespace;
  readonly STAGE: string;
  // Shared with the web Worker: it signs the sign-in it hands back (purpose-prefixed, see Grant.ts).
  readonly SESSION_SECRET: string;
  // This Worker's public origin, e.g. https://warmbuild-mcp-dev.mikitahimpel.com.
  readonly PUBLIC_URL: string;
  // The dashboard's origin, where users sign in with GitHub.
  readonly WEB_URL: string;
  // Set by the OAuth provider for the non-API routes.
  readonly OAUTH_PROVIDER?: OAuthHelpers;
}

// What a token carries: who signed in. Tenants are checked on every call (Access.ts).
export interface McpUser {
  readonly userId: string;
  readonly login: string;
  readonly isAdmin: boolean;
}
