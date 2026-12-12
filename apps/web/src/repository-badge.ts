// GET /badge/<owner>/<repo>.svg: the README badge of a public repository, with the share of its
// compile tasks the cache served in the last two weeks. Only build reports from the open-source
// pool count (the OIDC token said the repository is public), so a private repository's badge
// reads exactly like an unknown one's.
import { Context, Effect, Layer } from "effect";
import { type Badge, badgeSvg } from "./badge-svg.ts";
import { type AnalyticsOptions, analyticsQuery } from "./usage-stats.ts";

// Two weeks: a quiet project still has a few builds in it, and a change in its hit rate still
// shows within days.
export const BADGE_DAYS = 14;
// How long GitHub's camo, CDNs and this Worker's cache keep a badge, so a popular README costs at
// most one Analytics read an hour.
const BADGE_MAX_AGE_SECONDS = 3600;
// After a failed Analytics read: short, so the real number replaces the placeholder soon.
const RETRY_MAX_AGE_SECONDS = 300;
// From this share on, the cache serves most of a build: shields' brightgreen.
const GOOD_SHARE = 80;
// From this share on, the cache serves a good part of it: shields' yellowgreen.
const FAIR_SHARE = 50;

const OPEN_SOURCE_POOL = "open-source";
const LABEL = "warmbuild";
const NO_BUILDS: Badge = { label: LABEL, message: "no builds yet", color: "#9f9f9f" };

// GitHub's rules: an owner is 1-39 letters, digits or inner hyphens; a repository name is up to
// 100 letters, digits, dots, hyphens and underscores. Neither lets a quote into the SQL.
const BADGE_PATH = /^\/badge\/([^/]+)\/([^/]+)\.svg$/;
const OWNER = /^[a-z0-9][a-z0-9-]{0,38}$/i;
const REPOSITORY_NAME = /^[\w.-]{1,100}$/;
const DOT_NAMES = new Set([".", ".."]);

/** One usage pool's build reports for a repository. */
export interface PoolUsage {
  readonly pool: string;
  readonly builds: number;
  readonly hits: number;
  readonly misses: number;
}

export class RepositoryUsage extends Context.Service<
  RepositoryUsage,
  {
    // A repository's build reports in the last `days`, per pool; undefined when Analytics Engine
    // cannot be read. `repository` is `owner/name` in lower case.
    readonly byPool: (
      repository: string,
      days: number,
    ) => Effect.Effect<ReadonlyArray<PoolUsage> | undefined>;
  }
>()("warmbuild/RepositoryUsage") {
  // Build rows of the usage dataset (column layout: docs/architecture.md). The query asks for the
  // open-source pool only; `badgeFor` keeps only that pool again.
  static readonly analyticsEngine = (options: AnalyticsOptions) => {
    const dataset = options.dataset.replace(/[^a-z0-9_]/g, "");
    const query = analyticsQuery(options);
    const statement = (repository: string, days: number) =>
      `SELECT blob7 AS pool, SUM(_sample_interval) AS builds,
        SUM(_sample_interval * double16) AS hits, SUM(_sample_interval * double17) AS misses
       FROM ${dataset}
       WHERE blob1 = 'build' AND blob7 = '${OPEN_SOURCE_POOL}' AND lower(blob3) = '${repository}'
        AND timestamp > NOW() - INTERVAL '${Math.floor(days)}' DAY
       GROUP BY pool`;
    return Layer.succeed(RepositoryUsage, {
      byPool: (repository, days) =>
        Effect.tryPromise(() => query(statement(repository, days))).pipe(
          Effect.map((rows) => rows.map(poolUsageOf)),
          Effect.orElseSucceed(() => undefined),
        ),
    });
  };

  static readonly unavailable = Layer.succeed(RepositoryUsage, {
    byPool: () => Effect.succeed(undefined),
  });
}

const poolUsageOf = (row: Record<string, string | number>): PoolUsage => ({
  pool: String(row.pool),
  builds: Number(row.builds),
  hits: Number(row.hits),
  misses: Number(row.misses),
});

/** `owner/name` in lower case from a badge path, or undefined when it cannot be a repository. */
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

/** The badge for a repository's pools: open-source rows only, rounded down so 100% means all. */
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

const computeBadge = async (repository: string, usage: RepositoryUsage["Service"]) => {
  const pools = await Effect.runPromise(usage.byPool(repository, BADGE_DAYS));
  if (pools === undefined) return { response: svgResponse(NO_BUILDS, RETRY_MAX_AGE_SECONDS) };
  return { response: svgResponse(badgeFor(pools), BADGE_MAX_AGE_SECONDS), keep: true };
};

/**
 * Serves a badge from `cache` when it has one, else computes it and keeps it there for as long as
 * its Cache-Control says. A failed Analytics read is answered but not kept.
 */
export const badgeResponse = async (
  request: Request,
  usage: RepositoryUsage["Service"],
  cache: Cache | undefined,
) => {
  const repository = repositoryOfBadgePath(new URL(request.url).pathname);
  if (repository === undefined) return new Response("not found", { status: 404 });
  const key = new Request(new URL(`/badge/${repository}.svg`, request.url));
  const cached = await cache?.match(key);
  if (cached) return fromCache(cached);
  const computed = await computeBadge(repository, usage);
  if (computed.keep && cache) await cache.put(key, computed.response.clone());
  return computed.response;
};
