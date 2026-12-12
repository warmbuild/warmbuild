import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";

// Must match the bindings `alchemy.run.ts` gives the Mcp Worker.
export interface Env {
  readonly DB: D1Database;
  readonly OAUTH_KV: KVNamespace;
  readonly STAGE: string;
  readonly SESSION_SECRET: string;
  readonly PUBLIC_URL: string;
  readonly WEB_URL: string;
  readonly OAUTH_PROVIDER?: OAuthHelpers;
}

export interface McpUser {
  readonly userId: string;
  readonly login: string;
  readonly isAdmin: boolean;
}
