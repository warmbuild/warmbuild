import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as State from "alchemy/State";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as D1State from "./alchemy-d1-state.ts";

const day = 24 * 60 * 60;

// One bucket per store region; a tenant reads its nearest region first (docs/architecture.md).
// GitHub-hosted runners are in the US, so ENAM is the only region for now.
// Objects live 14 days and KV entries 7. The cache API re-uploads an object older than 7 days when a
// writer puts it again, so no KV entry outlives the objects it names.
const regions = ["enam"] as const;

const StoreBucket = (region: (typeof regions)[number], stage: string) =>
  Cloudflare.R2.Bucket(`Store${region.toUpperCase()}`, {
    name: `warmbuild-store-${region}-${stage}`,
    locationHint: region,
    lifecycleRules: [
      {
        id: "objects-14d",
        prefix: "t/",
        deleteObjectsTransition: { condition: { type: "Age", maxAge: 14 * day } },
      },
      {
        id: "abort-uploads-1d",
        abortMultipartUploadsTransition: { condition: { type: "Age", maxAge: day } },
      },
    ],
  });

export const Database = Cloudflare.D1.Database("Database", { migrations: "./migrations" });

const state = Layer.unwrap(
  Effect.gen(function* () {
    const local = yield* Alchemy.ALCHEMY_DEV;
    return local
      ? State.localState()
      : D1State.d1State({ databaseName: "warmbuild-alchemy-state" });
  }).pipe(Effect.orDie),
);

export default Alchemy.Stack(
  "warmbuild",
  { providers: Cloudflare.providers(), state },
  Effect.gen(function* () {
    const stage = yield* Alchemy.Stage;
    const stores: Record<string, Effect.Success<ReturnType<typeof StoreBucket>>> = {};
    for (const region of regions)
      stores[`STORE_${region.toUpperCase()}`] = yield* StoreBucket(region, stage);
    const db = yield* Database;
    // Signs cache sessions and dashboard sessions (each with its own purpose prefix). From Proton
    // Pass, like every secret: see AGENTS.md.
    const local = yield* Alchemy.ALCHEMY_DEV;
    const sessionSecret = yield* Config.Redacted("SESSION_SECRET").pipe(
      local
        ? Config.withDefault(Redacted.make("local-dev-only-session-secret-not-for-any-stage"))
        : (c) => c,
    );
    const usage = yield* Cloudflare.AnalyticsEngine.Dataset("Usage", {
      dataset: `warmbuild_${stage}_usage`,
    });
    // First-party product analytics (docs/analytics.md): page views, sign-ups, activation.
    const events = yield* Cloudflare.AnalyticsEngine.Dataset("Events", {
      dataset: `warmbuild_${stage}_events`,
    });
    // The GitHub App, once the owner has created it (docs/runbook.md). Without it `@default`
    // write rules mean main or master.
    const githubAppId = yield* Config.String("GITHUB_APP_ID").pipe(Config.withDefault(""));
    const githubAppKey = yield* Config.option(Config.Redacted("GITHUB_APP_PRIVATE_KEY"));
    const githubClientId = yield* Config.String("GITHUB_CLIENT_ID").pipe(Config.withDefault(""));
    const githubAppSlug = yield* Config.String("GITHUB_APP_SLUG").pipe(Config.withDefault(""));
    const githubClientSecret = yield* Config.option(Config.Redacted("GITHUB_CLIENT_SECRET"));
    const githubWebhookSecret = yield* Config.option(Config.Redacted("GITHUB_WEBHOOK_SECRET"));
    // Read access to Analytics Engine for the quota sweep and dashboard stats.
    const analyticsToken = yield* Config.option(Config.Redacted("ANALYTICS_API_TOKEN"));
    const accountId = yield* Config.String("CLOUDFLARE_ACCOUNT_ID").pipe(Config.withDefault(""));
    const adminGithubId = yield* Config.String("ADMIN_GITHUB_ID").pipe(
      Config.withDefault("35845120"),
    );
    // Team plan requests email support through a send_email binding. Off until the owner has
    // turned on Email Routing for the zone with support@ as a verified destination
    // (docs/runbook.md, "Team plan requests"); the Worker stores requests either way.
    const teamRequestEmailOn = yield* Config.String("TEAM_REQUEST_EMAIL").pipe(
      Config.withDefault(""),
    );
    const teamRequestEmail =
      teamRequestEmailOn === "true"
        ? {
            TEAM_REQUEST_EMAIL: yield* Cloudflare.Email.SendEmail("TeamRequestEmail", {
              destinationAddress: "support@warmbuild.dev",
              allowedSenderAddresses: ["team-requests@warmbuild.dev"],
            }),
          }
        : {};
    const optional = <K extends string, V>(key: K, value: Option.Option<V>) =>
      (Option.isSome(value) ? { [key]: value.value } : {}) as Partial<Record<K, V>>;
    // Custom domains per stage: prod on the apex, dev on one-level subdomains (Universal SSL covers
    // the apex and *.<zone> only, so no deeper names).
    const zone = yield* Config.String("DOMAIN_ZONE").pipe(Config.withDefault("warmbuild.dev"));
    const hostnames: Record<string, { cacheApi: string; web: string; mcp: string }> = {
      dev: { cacheApi: `cache-dev.${zone}`, web: `dev.${zone}`, mcp: `mcp-dev.${zone}` },
      prod: { cacheApi: `cache.${zone}`, web: zone, mcp: `mcp.${zone}` },
    };
    // The Action reference in setup snippets: the public release repository (scripts/publish-action.sh).
    const actionRefs: Record<string, string> = {
      dev: "warmbuild/action@v1",
      prod: "warmbuild/action@v1",
    };
    const actionRef = yield* Config.String("ACTION_REF").pipe(
      Config.withDefault(actionRefs[stage] ?? "warmbuild/action@v1"),
    );
    const cacheApiHost = yield* Config.String("CACHE_API_HOSTNAME").pipe(
      Config.withDefault(hostnames[stage]?.cacheApi ?? ""),
    );
    const webHost = yield* Config.String("WEB_HOSTNAME").pipe(
      Config.withDefault(hostnames[stage]?.web ?? ""),
    );
    const mcpHost = yield* Config.String("MCP_HOSTNAME").pipe(
      Config.withDefault(hostnames[stage]?.mcp ?? ""),
    );
    const webUrl = webHost ? `https://${webHost}` : local ? "http://localhost:8788" : "";
    const mcpUrl = mcpHost ? `https://${mcpHost}` : local ? "http://localhost:8789" : "";
    const domain = (name: string) => (name ? { domain: { name, zoneName: zone } } : {});
    const observability = { enabled: true, logs: { enabled: true, invocationLogs: false } };
    const cacheApi = yield* Cloudflare.Worker("CacheApi", {
      name: `warmbuild-cache-api-${stage}`,
      main: "./apps/cache-api/src/worker.ts",
      env: {
        ...stores,
        DB: db,
        USAGE: usage,
        EVENTS: events,
        STAGE: stage,
        SESSION_SECRET: sessionSecret,
        OIDC_AUDIENCE: "warmbuild",
        CACHE_DISABLED: Config.String("CACHE_DISABLED").pipe(Config.withDefault("")),
        GITHUB_APP_ID: githubAppId,
        ...optional("GITHUB_APP_PRIVATE_KEY", githubAppKey),
      },
      compatibility: { date: "2026-10-01", flags: ["nodejs_compat"] },
      observability,
      ...domain(cacheApiHost),
      dev: { host: "0.0.0.0", port: 8787 },
    });
    // The dashboard and landing page: `pnpm --filter @warmbuild/web build` writes apps/web/dist
    // before a deploy.
    const web = yield* Cloudflare.Worker("Web", {
      name: `warmbuild-web-${stage}`,
      main: "./apps/web/src/worker.ts",
      assets: {
        directory: "./apps/web/dist",
        htmlHandling: "auto-trailing-slash",
        // "/", the docs and install.sh go through the Worker to be counted (docs/analytics.md).
        runWorkerFirst: [
          "/api/*",
          "/auth/*",
          "/github/*",
          "/setup",
          "/app",
          "/r/*",
          "/badge/*",
          "/",
          "/docs",
          "/docs/*",
          "/install.sh",
        ],
      },
      env: {
        DB: db,
        EVENTS: events,
        EVENTS_DATASET: `warmbuild_${stage}_events`,
        STAGE: stage,
        SESSION_SECRET: sessionSecret,
        PUBLIC_URL: webUrl,
        MCP_URL: mcpUrl,
        ACTION_REF: actionRef,
        CACHE_URL: cacheApiHost ? `https://${cacheApiHost}` : local ? "http://localhost:8787" : "",
        ADMIN_GITHUB_ID: adminGithubId,
        GITHUB_APP_SLUG: githubAppSlug,
        GITHUB_CLIENT_ID: githubClientId,
        ...optional("GITHUB_CLIENT_SECRET", githubClientSecret),
        ...optional("GITHUB_WEBHOOK_SECRET", githubWebhookSecret),
        GITHUB_APP_ID: githubAppId,
        ...optional("GITHUB_APP_PRIVATE_KEY", githubAppKey),
        CLOUDFLARE_ACCOUNT_ID: accountId,
        ...optional("ANALYTICS_API_TOKEN", analyticsToken),
        USAGE_DATASET: `warmbuild_${stage}_usage`,
        ...teamRequestEmail,
      },
      crons: ["*/15 * * * *"],
      compatibility: { date: "2026-10-01", flags: ["nodejs_compat"] },
      observability,
      ...domain(webHost),
      dev: { host: "0.0.0.0", port: 8788 },
    });
    // The remote MCP server for agents without a shell (apps/mcp): OAuth with the dashboard's GitHub
    // sign-in, read-only tools over the CI reports. Its OAuth clients, grants and tokens live in D1.
    const mcp = yield* Cloudflare.Worker("Mcp", {
      name: `warmbuild-mcp-${stage}`,
      main: "./apps/mcp/src/worker.ts",
      env: {
        DB: db,
        STAGE: stage,
        SESSION_SECRET: sessionSecret,
        PUBLIC_URL: mcpUrl,
        WEB_URL: webUrl,
      },
      // global_fetch_strictly_public: the OAuth provider fetches clients' metadata documents (CIMD).
      compatibility: {
        date: "2026-10-01",
        flags: ["nodejs_compat", "global_fetch_strictly_public"],
      },
      observability,
      ...domain(mcpHost),
      dev: { host: "0.0.0.0", port: 8789 },
    });
    return { cacheApi: cacheApi.url, web: web.url, mcp: mcp.url };
  }),
);
