// Only the open-source pool counts (the OIDC token said the repository is public), so a private
// repository's badge reads exactly like an unknown one's.
import { analyticsQuery, type AnalyticsRow } from "@warmbuild/backend/analytics-engine";
import { Context, Effect, Layer, Option } from "effect";
import { HttpClient } from "effect/http";
import { type Badge, badgeSvg } from "./svg.ts";
import { WebConfig } from "../config.ts";
import { webRoute } from "../routes.ts";
import { type AnalyticsOptions, usageDatasetOf } from "../usage-stats.ts";

export const BADGE_DAYS = 14;
const BADGE_MAX_AGE_SECONDS = 3600;
const RETRY_MAX_AGE_SECONDS = 300;
const GOOD_SHARE = 80;
const FAIR_SHARE = 50;

const OPEN_SOURCE_POOL = "open-source";
const LABEL = "warmbuild";
const NO_BUILDS: Badge = { label: LABEL, message: "no builds yet", color: "#9f9f9f" };

// Neither GitHub's owner nor its repository name rules let a quote into the SQL.
const BADGE_PATH = /^\/badge\/([^/]+)\/([^/]+)\.svg$/;
const OWNER = /^[a-z0-9][a-z0-9-]{0,38}$/i;
const REPOSITORY_NAME = /^[\w.-]{1,100}$/;
const DOT_NAMES = new Set([".", ".."]);

export interface PoolUsage {
  readonly pool: string;
  readonly builds: number;
  readonly hits: number;
  readonly misses: number;
}

interface PoolReader {
  readonly byPool: (
    repository: string,
    days: number,
  ) => Effect.Effect<ReadonlyArray<PoolUsage> | undefined>;
}

const poolReader = (client: HttpClient.HttpClient, options: AnalyticsOptions): PoolReader => {
  const dataset = options.dataset.replace(/[^a-z0-9_]/g, "");
  const query = analyticsQuery(client, options);
  const statement = (repository: string, days: number) =>
    `SELECT blob7 AS pool, SUM(_sample_interval) AS builds,
        SUM(_sample_interval * double16) AS hits, SUM(_sample_interval * double17) AS misses
       FROM ${dataset}
       WHERE blob1 = 'build' AND blob7 = '${OPEN_SOURCE_POOL}' AND lower(blob3) = '${repository}'
        AND timestamp > NOW() - INTERVAL '${Math.floor(days)}' DAY
       GROUP BY pool`;
  return {
    byPool: (repository, days) =>
      query(statement(repository, days)).pipe(
        Effect.map((rows) => rows.map(poolUsageOf)),
        Effect.orElseSucceed(() => undefined),
      ),
  };
};

export class RepositoryUsage extends Context.Service<RepositoryUsage, PoolReader>()(
  "warmbuild/RepositoryUsage",
) {
  static readonly analyticsEngine = (options: AnalyticsOptions) =>
    Layer.effect(
      RepositoryUsage,
      Effect.map(HttpClient.HttpClient, (client) => poolReader(client, options)),
    );

  static readonly unavailable = Layer.succeed(RepositoryUsage, {
    byPool: () => Effect.succeed(undefined),
  });

  static readonly layer = Layer.unwrap(
    WebConfig.useSync(({ analytics }) =>
      Option.match(analytics, {
        onNone: () => RepositoryUsage.unavailable,
        onSome: (config) => RepositoryUsage.analyticsEngine(usageDatasetOf(config)),
      }),
    ),
  );
}

// The Workers cache, where the runtime has one.
const edgeCache = Effect.sync(() =>
  typeof caches === "undefined" ? Option.none<Cache>() : Option.some(caches.default),
);

const poolUsageOf = (row: AnalyticsRow): PoolUsage => ({
  pool: String(row.pool),
  builds: Number(row.builds),
  hits: Number(row.hits),
  misses: Number(row.misses),
});

export const repositoryOfBadgePath = (pathname: string) => {
  const match = BADGE_PATH.exec(pathname);
  if (!match) return undefined;
  const [, owner = "", name = ""] = match;
  if (!OWNER.test(owner) || !REPOSITORY_NAME.test(name) || DOT_NAMES.has(name)) return undefined;
  return `${owner}/${name}`.toLowerCase();
};

const colorOf = (share: number) => {
  if (share >= GOOD_SHARE) return "#4c1";
  if (share >= FAIR_SHARE) return "#a4a61d";
  return "#dfb317";
};

export const badgeFor = (pools: ReadonlyArray<PoolUsage>): Badge => {
  const open = pools.filter((usage) => usage.pool === OPEN_SOURCE_POOL);
  const hits = open.reduce((sum, usage) => sum + usage.hits, 0);
  const lookups = hits + open.reduce((sum, usage) => sum + usage.misses, 0);
  if (lookups <= 0) return NO_BUILDS;
  const share = Math.floor((100 * hits) / lookups);
  return { label: LABEL, message: `${share}% cached`, color: colorOf(share) };
};

const svgHeaders = (maxAgeSeconds: number) => ({
  "content-type": "image/svg+xml; charset=utf-8",
  "cache-control": `public, max-age=${maxAgeSeconds}`,
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
  "x-content-type-options": "nosniff",
});

const svgResponse = (badge: Badge, maxAgeSeconds: number) =>
  new Response(badgeSvg(badge), { headers: svgHeaders(maxAgeSeconds) });

// The Workers cache answers with the zone's browser TTL in Cache-Control (4 hours on
// warmbuild.dev), so a kept badge goes out with this Worker's own headers again.
const fromCache = (cached: Response) =>
  new Response(cached.body, { headers: svgHeaders(BADGE_MAX_AGE_SECONDS) });

const computeBadge = (repository: string) =>
  Effect.gen(function* () {
    const usage = yield* RepositoryUsage;
    const pools = yield* usage.byPool(repository, BADGE_DAYS);
    if (pools === undefined) return { response: svgResponse(NO_BUILDS, RETRY_MAX_AGE_SECONDS) };
    return { response: svgResponse(badgeFor(pools), BADGE_MAX_AGE_SECONDS), keep: true };
  });

const cachedBadge = (cache: Option.Option<Cache>, key: Request) =>
  Option.match(cache, {
    onNone: () => Effect.succeed(undefined),
    onSome: (edge) => Effect.promise(() => edge.match(key)),
  });

const keepBadge = (cache: Option.Option<Cache>, key: Request, response: Response) =>
  Option.match(cache, {
    onNone: () => Effect.void,
    onSome: (edge) => Effect.promise(() => edge.put(key, response.clone())),
  });

export const badge = webRoute((request) =>
  Effect.gen(function* () {
    const repository = repositoryOfBadgePath(new URL(request.url).pathname);
    if (repository === undefined) return new Response("not found", { status: 404 });
    const cache = yield* edgeCache;
    const key = new Request(new URL(`/badge/${repository}.svg`, request.url));
    const cached = yield* cachedBadge(cache, key);
    if (cached) return fromCache(cached);
    const computed = yield* computeBadge(repository);
    if (computed.keep) yield* keepBadge(cache, key, computed.response);
    return computed.response;
  }),
);
