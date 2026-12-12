import type { DayStats, Stats } from "@warmbuild/api";
import { COLD_MISSES_PER_HIT, msPerMiss, timeSavedMs } from "@warmbuild/api/time-saved";
import { Context, Effect, Layer, Option, Redacted } from "effect";
import { type AnalyticsConfig, WebConfig } from "./config.ts";

export interface SubjectStats {
  readonly subject: string;
  readonly builds: number;
  readonly hits: number;
  readonly misses: number;
  readonly lastAt: number;
}

export interface AnalyticsOptions {
  readonly accountId: string;
  readonly token: Redacted.Redacted;
  readonly dataset: string;
}

export const usageDatasetOf = (analytics: AnalyticsConfig): AnalyticsOptions => ({
  accountId: analytics.accountId,
  token: analytics.token,
  dataset: analytics.usageDataset,
});

type AnalyticsRow = Record<string, string | number>;

export const analyticsQuery =
  (options: Omit<AnalyticsOptions, "dataset">) =>
  async (sql: string): Promise<Array<AnalyticsRow>> => {
    const account = `https://api.cloudflare.com/client/v4/accounts/${options.accountId}`;
    const response = await fetch(`${account}/analytics_engine/sql`, {
      method: "POST",
      headers: { authorization: `Bearer ${Redacted.value(options.token)}` },
      body: sql,
    });
    if (!response.ok) throw new Error(`analytics ${response.status}`);
    return ((await response.json()) as { data: Array<AnalyticsRow> }).data;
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
  static readonly analyticsEngine = (options: AnalyticsOptions) => {
    const ds = options.dataset.replace(/[^a-z0-9_]/g, "");
    const whereFor = (tenantId: string, days: number) => {
      const tenant = tenantId.replace(/[^A-Za-z0-9_-]/g, "");
      const n = Math.max(1, Math.min(90, Math.floor(days)));
      return `blob1 = 'build' AND index1 = '${tenant}' AND timestamp > NOW() - INTERVAL '${n}' DAY`;
    };
    const query = analyticsQuery(options);
    return Layer.succeed(UsageStats, {
      bySubject: (tenantId, days) =>
        Effect.tryPromise(async () => {
          const rows = await query(
            `SELECT blob6 AS subject, SUM(_sample_interval) AS builds, SUM(_sample_interval * double16) AS hits,
              SUM(_sample_interval * double17) AS misses, toUnixTimestamp(MAX(timestamp)) AS lastAt
             FROM ${ds} WHERE ${whereFor(tenantId, days)} AND blob6 LIKE 'token:%' GROUP BY subject`,
          );
          return rows.map((r) => ({
            subject: String(r.subject),
            builds: Number(r.builds),
            hits: Number(r.hits),
            misses: Number(r.misses),
            lastAt: Number(r.lastAt) * 1000,
          }));
        }).pipe(Effect.orElseSucceed(() => undefined)),
      forTenant: (tenantId, days) =>
        Effect.tryPromise(async () => {
          const where = whereFor(tenantId, days);
          const rows = await query(
            `SELECT formatDateTime(toStartOfDay(timestamp), '%Y-%m-%d') AS day, SUM(_sample_interval) AS builds,
              SUM(_sample_interval * double16) AS hits, SUM(_sample_interval * double17) AS misses,
              SUM(_sample_interval * double15) AS bytesDown, SUM(_sample_interval * double14) AS bytesUp,
              SUM(_sample_interval * double18) AS durationMs
             FROM ${ds} WHERE ${where} GROUP BY day ORDER BY day`,
          );
          const cold = await query(
            `SELECT SUM(_sample_interval * double18) AS ms, SUM(_sample_interval * double17) AS misses FROM ${ds}
             WHERE ${where} AND double17 > 0 AND double17 > ${COLD_MISSES_PER_HIT} * double16`,
          );
          const daysOut: Array<DayStats> = rows.map((r) => ({
            day: String(r.day),
            builds: Number(r.builds),
            hits: Number(r.hits),
            misses: Number(r.misses),
            bytesDown: Number(r.bytesDown),
            bytesUp: Number(r.bytesUp),
            durationMs: Number(r.durationMs),
          }));
          // A cold build is what time-saved.ts's isColdBuild says, asked in SQL above.
          const coldTotals = {
            durationMs: Number(cold[0]?.ms ?? 0),
            misses: Number(cold[0]?.misses ?? 0),
          };
          const missCostMs = msPerMiss(coldTotals);
          const hits = daysOut.reduce((s, d) => s + d.hits, 0);
          return { available: true, days: daysOut, timeSavedMs: timeSavedMs(hits, missCostMs) };
        }).pipe(Effect.orElseSucceed(() => ({ available: false, days: [], timeSavedMs: 0 }))),
    });
  };

  static readonly unavailable = Layer.succeed(UsageStats, {
    forTenant: () => Effect.succeed({ available: false, days: [], timeSavedMs: 0 }),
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
