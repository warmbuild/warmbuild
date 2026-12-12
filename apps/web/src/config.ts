import { Config, Context, Effect, Layer, type Option, type Redacted } from "effect";

const DEFAULT_ACTION_REF = "warmbuild/action@v1";

export interface GitHubOAuthConfig {
  readonly clientId: string;
  readonly clientSecret: Redacted.Redacted;
}

export interface GitHubAppConfig {
  readonly appId: string;
  readonly privateKey: Redacted.Redacted;
}

export interface AnalyticsConfig {
  readonly accountId: string;
  readonly token: Redacted.Redacted;
  readonly usageDataset: string;
  readonly eventsDataset: string;
}

export interface WebConfigShape {
  readonly sessionSecret: Redacted.Redacted;
  readonly publicUrl: string;
  readonly secureCookies: boolean;
  readonly cacheUrl: string;
  readonly mcpUrl: Option.Option<string>;
  readonly actionRef: string;
  readonly adminGithubId: Option.Option<string>;
  readonly githubAppSlug: Option.Option<string>;
  readonly githubClientId: Option.Option<string>;
  readonly githubOAuth: Option.Option<GitHubOAuthConfig>;
  readonly githubWebhookSecret: Option.Option<Redacted.Redacted>;
  readonly githubApp: Option.Option<GitHubAppConfig>;
  readonly analytics: Option.Option<AnalyticsConfig>;
}

const githubOAuth = Config.option(
  Config.all({
    clientId: Config.String("GITHUB_CLIENT_ID"),
    clientSecret: Config.Redacted("GITHUB_CLIENT_SECRET"),
  }),
);

const githubApp = Config.option(
  Config.all({
    appId: Config.String("GITHUB_APP_ID"),
    privateKey: Config.Redacted("GITHUB_APP_PRIVATE_KEY"),
  }),
);

const analyticsFor = (stage: string) =>
  Config.option(
    Config.all({
      accountId: Config.String("CLOUDFLARE_ACCOUNT_ID"),
      token: Config.Redacted("ANALYTICS_API_TOKEN"),
      usageDataset: Config.String("USAGE_DATASET").pipe(
        Config.withDefault(`warmbuild_${stage}_usage`),
      ),
      eventsDataset: Config.String("EVENTS_DATASET").pipe(
        Config.withDefault(`warmbuild_${stage}_events`),
      ),
    }),
  );

// Alchemy sets PUBLIC_URL and CACHE_URL to "" on a stage without a hostname, and the Worker still
// serves there, so an empty value is not an error.
const urlOrEmpty = (name: string) => Config.String(name).pipe(Config.withDefault(""));

const readWebConfig = Effect.gen(function* () {
  const stage = yield* Config.String("STAGE");
  const publicUrl = yield* urlOrEmpty("PUBLIC_URL");
  return {
    sessionSecret: yield* Config.Redacted("SESSION_SECRET"),
    publicUrl,
    secureCookies: publicUrl.startsWith("https:"),
    cacheUrl: yield* urlOrEmpty("CACHE_URL"),
    mcpUrl: yield* Config.option(Config.String("MCP_URL")),
    actionRef: yield* Config.String("ACTION_REF").pipe(Config.withDefault(DEFAULT_ACTION_REF)),
    adminGithubId: yield* Config.option(Config.String("ADMIN_GITHUB_ID")),
    githubAppSlug: yield* Config.option(Config.String("GITHUB_APP_SLUG")),
    githubClientId: yield* Config.option(Config.String("GITHUB_CLIENT_ID")),
    githubOAuth: yield* githubOAuth,
    githubWebhookSecret: yield* Config.option(Config.Redacted("GITHUB_WEBHOOK_SECRET")),
    githubApp: yield* githubApp,
    analytics: yield* analyticsFor(stage),
  } satisfies WebConfigShape;
});

export class WebConfig extends Context.Service<WebConfig, WebConfigShape>()("warmbuild/WebConfig") {
  static readonly layer = Layer.effect(WebConfig, readWebConfig);
}
