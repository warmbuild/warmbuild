import { Context } from "effect";
import type { TeamRequestMailer } from "./team-requests/email.ts";

// Must match the bindings `alchemy.run.ts` gives the Web Worker.
export interface Env {
  readonly DB: D1Database;
  readonly ASSETS?: Fetcher;
  readonly STAGE: string;
  readonly SESSION_SECRET: string;
  readonly PUBLIC_URL: string;
  readonly CACHE_URL: string;
  readonly MCP_URL?: string;
  readonly ACTION_REF?: string;
  readonly ADMIN_GITHUB_ID: string;
  readonly GITHUB_APP_SLUG?: string;
  readonly GITHUB_CLIENT_ID?: string;
  readonly GITHUB_CLIENT_SECRET?: string;
  readonly GITHUB_WEBHOOK_SECRET?: string;
  readonly GITHUB_APP_ID?: string;
  readonly GITHUB_APP_PRIVATE_KEY?: string;
  readonly CLOUDFLARE_ACCOUNT_ID?: string;
  readonly ANALYTICS_API_TOKEN?: string;
  readonly USAGE_DATASET?: string;
  readonly EVENTS?: AnalyticsEngineDataset;
  readonly EVENTS_DATASET?: string;
  readonly TEAM_REQUEST_EMAIL?: TeamRequestMailer;
}

export class WebEnv extends Context.Service<WebEnv, Env>()("warmbuild/WebEnv") {}
