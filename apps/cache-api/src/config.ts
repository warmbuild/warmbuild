import { Config, Context, Layer, Option, Redacted } from "effect";

export interface GitHubAppConfig {
  readonly appId: string;
  readonly privateKey: Redacted.Redacted;
}

// Not Config.Boolean: only this exact value turns the cache off.
const CACHE_DISABLED_FLAG = "1";
const DEFAULT_OIDC_AUDIENCE = "warmbuild";

const githubApp = Config.option(
  Config.all({
    appId: Config.String("GITHUB_APP_ID"),
    privateKey: Config.Redacted("GITHUB_APP_PRIVATE_KEY"),
  }),
);

const cacheDisabled = Config.String("CACHE_DISABLED").pipe(
  Config.map((flag) => flag === CACHE_DISABLED_FLAG),
  Config.withDefault(false),
);

export class CacheConfig extends Context.Service<
  CacheConfig,
  {
    readonly sessionSecret: Redacted.Redacted;
    readonly oidcAudience: string;
    readonly cacheDisabled: boolean;
    readonly githubApp: Option.Option<GitHubAppConfig>;
  }
>()("warmbuild/CacheConfig") {
  static readonly layer = Layer.effect(
    CacheConfig,
    Config.all({
      sessionSecret: Config.Redacted("SESSION_SECRET"),
      oidcAudience: Config.String("OIDC_AUDIENCE").pipe(Config.withDefault(DEFAULT_OIDC_AUDIENCE)),
      cacheDisabled,
      githubApp,
    }),
  );
}
