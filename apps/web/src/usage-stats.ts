import type { DayStats, Stats } from "@warmbuild/api";
import { COLD_MISSES_PER_HIT, msPerMiss, timeSavedMs } from "@warmbuild/api/time-saved";
import {
  type AnalyticsAccount,
  analyticsQuery,
  type AnalyticsRow,
} from "@warmbuild/backend/analytics-engine";
import { Context, Effect, Layer, Option } from "effect";
import { HttpClient } from "effect/http";
import { type AnalyticsConfig, WebConfig } from "./config.ts";

export interface SubjectStats {
  readonly subject: string;
  readonly builds: number;
  readonly hits: number;
  readonly misses: number;
  readonly lastAt: number;
}

export interface AnalyticsOptions extends AnalyticsAccount {
  readonly dataset: string;
}

export const usageDatasetOf = (analytics: AnalyticsConfig): AnalyticsOptions => ({
  accountId: analytics.accountId,
  token: analytics.token,
  dataset: analytics.usageDataset,
});

const whereFor = (tenantId: string, days: number) => {
  const tenant = tenantId.replace(/[^A-Za-z0-9_-]/g, "");
  const n = Math.max(1, Math.min(90, Math.floor(days)));
  return `blob1 = 'build' AND index1 = '${tenant}' AND timestamp > NOW() - INTERVAL '${n}' DAY`;
};

const NO_STATS: Stats = { available: false, days: [], timeSavedMs: 0 };

const subjectOf = (r: AnalyticsRow): SubjectStats => ({
  subject: String(r.subject),
  builds: Number(r.builds),
  hits: Number(r.hits),
  misses: Number(r.misses),
  lastAt: Number(r.lastAt) * 1000,
});

const dayOf = (r: AnalyticsRow): DayStats => ({
  day: String(r.day),
  builds: Number(r.builds),
  hits: Number(r.hits),
  misses: Number(r.misses),
  bytesDown: Number(r.bytesDown),
  bytesUp: Number(r.bytesUp),
  durationMs: Number(r.durationMs),
});

const statsOf = (rows: ReadonlyArray<AnalyticsRow>, cold: ReadonlyArray<AnalyticsRow>): Stats => {
  const days = rows.map(dayOf);
  // A cold build is what time-saved.ts's isColdBuild says, asked in SQL.
  const coldTotals = {
    durationMs: Number(cold[0]?.ms ?? 0),
    misses: Number(cold[0]?.misses ?? 0),
  };
  const missCostMs = msPerMiss(coldTotals);
  const hits = days.reduce((s, d) => s + d.hits, 0);
  return { available: true, days, timeSavedMs: timeSavedMs(hits, missCostMs) };
};

export class UsageStats extends Context.Service<
  UsageStats,
  {
    readonly forTenant: (tenantId: string, days: number) => Effect.Effect<Stats>;
    readonly bySubject: (
      tenantId: string,
      days: number,
    ) => Effect.Effect<ReadonlyArray<SubjectStats> | undefined>;
  }
>()("warmbuild/UsageStats") {
  static readonly analyticsEngine = (options: AnalyticsOptions) =>
    Layer.effect(
      UsageStats,
      Effect.gen(function* () {
        const query = analyticsQuery(yield* HttpClient.HttpClient, options);
        const ds = options.dataset.replace(/[^a-z0-9_]/g, "");
        return {
          bySubject: (tenantId, days) =>
            query(
              `SELECT blob6 AS subject, SUM(_sample_interval) AS builds, SUM(_sample_interval * double16) AS hits,
              SUM(_sample_interval * double17) AS misses, toUnixTimestamp(MAX(timestamp)) AS lastAt
             FROM ${ds} WHERE ${whereFor(tenantId, days)} AND blob6 LIKE 'token:%' GROUP BY subject`,
            ).pipe(
              Effect.map((rows) => rows.map(subjectOf)),
              Effect.orElseSucceed(() => undefined),
            ),
          forTenant: (tenantId, days) => {
            const where = whereFor(tenantId, days);
            const rows = query(
              `SELECT formatDateTime(toStartOfDay(timestamp), '%Y-%m-%d') AS day, SUM(_sample_interval) AS builds,
              SUM(_sample_interval * double16) AS hits, SUM(_sample_interval * double17) AS misses,
              SUM(_sample_interval * double15) AS bytesDown, SUM(_sample_interval * double14) AS bytesUp,
              SUM(_sample_interval * double18) AS durationMs
             FROM ${ds} WHERE ${where} GROUP BY day ORDER BY day`,
            );
            const cold = query(
              `SELECT SUM(_sample_interval * double18) AS ms, SUM(_sample_interval * double17) AS misses FROM ${ds}
             WHERE ${where} AND double17 > 0 AND double17 > ${COLD_MISSES_PER_HIT} * double16`,
            );
            return Effect.zipWith(rows, cold, statsOf).pipe(Effect.orElseSucceed(() => NO_STATS));
          },
        };
      }),
    );

  static readonly unavailable = Layer.succeed(UsageStats, {
    forTenant: () => Effect.succeed(NO_STATS),
    bySubject: () => Effect.succeed(undefined),
  });

  static readonly layer = Layer.unwrap(
    WebConfig.useSync(({ analytics }) =>
      Option.match(analytics, {
        onNone: () => UsageStats.unavailable,
        onSome: (config) => UsageStats.analyticsEngine(usageDatasetOf(config)),
      }),
    ),
  );

  static readonly fixed = (stats: Stats, subjects: ReadonlyArray<SubjectStats> = []) =>
    Layer.succeed(UsageStats, {
      forTenant: () => Effect.succeed(stats),
      bySubject: () => Effect.succeed(subjects),
    });
}
