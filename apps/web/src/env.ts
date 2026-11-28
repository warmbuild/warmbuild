import { Context } from "effect";
import type { TeamRequestMailer } from "./team-request-email.ts";

// Must match the bindings `alchemy.run.ts` gives the Web Worker.
export interface Env {
  readonly DB: D1Database;
  readonly ASSETS?: Fetcher;
  readonly STAGE: string;
  readonly SESSION_SECRET: string;
  // This Worker's public origin, e.g. https://warmbuild.dev.
  readonly PUBLIC_URL: string;
  readonly CACHE_URL: string;
  // The MCP Worker's origin, where /auth/mcp sends signed-in users back.
  readonly MCP_URL?: string;
  // The Action reference shown in setup snippets, e.g. warmbuild/action@v1.
  readonly ACTION_REF?: string;
  // GitHub user id of the site admin.
  readonly ADMIN_GITHUB_ID: string;
  readonly GITHUB_APP_SLUG?: string;
  readonly GITHUB_CLIENT_ID?: string;
  readonly GITHUB_CLIENT_SECRET?: string;
  readonly GITHUB_WEBHOOK_SECRET?: string;
  // The App's own credentials: repository access checks for developers (team access).
  readonly GITHUB_APP_ID?: string;
  readonly GITHUB_APP_PRIVATE_KEY?: string;
  readonly CLOUDFLARE_ACCOUNT_ID?: string;
  readonly ANALYTICS_API_TOKEN?: string;
  readonly USAGE_DATASET?: string;
  // Product analytics (docs/analytics.md): written through EVENTS, read by name for the Growth page.
  readonly EVENTS?: AnalyticsEngineDataset;
  readonly EVENTS_DATASET?: string;
  // Emails support about Team plan requests (team-request-email.ts); absent until Email Routing
  // is on for the zone and alchemy.run.ts is told so (TEAM_REQUEST_EMAIL=true).
  readonly TEAM_REQUEST_EMAIL?: TeamRequestMailer;
}

export class WebEnv extends Context.Service<WebEnv, Env>()("warmbuild/WebEnv") {}
