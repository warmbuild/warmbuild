import { Context, Effect, Layer, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import type { Quota } from "./tenants.ts";

export interface TenantUsage {
  readonly tenantId: string;
  // Bytes stored in the last 14 days: what the store holds for the tenant, since its lifecycle
  // rule deletes an object 14 days after it was put. Objects it had already are not counted.
  readonly storageBytes: number;
  readonly egressBytes: number;
  readonly ops: number;
}

const NO_USAGE: Usage = { storageBytes: 0, egressBytes: 0, ops: 0 };

export class UsageSourceError extends Schema.TaggedError<UsageSourceError>()("UsageSourceError", {
  message: Schema.String,
}) {}

interface AnalyticsOptions {
  readonly accountId: string;
  readonly token: string;
  readonly dataset: string;
}

const ANALYTICS_API = "https://api.cloudflare.com/client/v4/accounts";

type AnalyticsRow = Readonly<Record<string, unknown>>;

const AnalyticsAnswer = Schema.Struct({
  data: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
});

const storageQuery = (dataset: string) =>
  [
    "SELECT index1 AS tenant, SUM(_sample_interval * double14) AS bytes",
    `FROM ${dataset}`,
    "WHERE blob1 = 'batch' AND timestamp > NOW() - INTERVAL '14' DAY",
    "GROUP BY tenant",
  ].join(" ");

const monthQuery = (dataset: string) =>
  [
    "SELECT index1 AS tenant, SUM(_sample_interval * double15) AS egress,",
    "SUM(_sample_interval * double1) AS ops",
    `FROM ${dataset}`,
    "WHERE blob1 = 'batch' AND timestamp >= toStartOfMonth(NOW())",
    "GROUP BY tenant",
  ].join(" ");

const runQuery = Effect.fnUntraced(function* (
  http: HttpClient.HttpClient,
  options: AnalyticsOptions,
  sql: string,
) {
  const request = HttpClientRequest.post(
    `${ANALYTICS_API}/${options.accountId}/analytics_engine/sql`,
  ).pipe(HttpClientRequest.bearerToken(options.token), HttpClientRequest.bodyText(sql));
  const response = yield* http.execute(request);
  if (response.status < 200 || response.status >= 300) {
    return yield* new UsageSourceError({ message: `analytics ${response.status}` });
  }
  const answer = yield* HttpClientResponse.schemaBodyJson(AnalyticsAnswer)(response);
  return answer.data;
});

type Usage = Omit<TenantUsage, "tenantId">;

const usageByTenant = (
  storage: ReadonlyArray<AnalyticsRow>,
  month: ReadonlyArray<AnalyticsRow>,
): ReadonlyArray<TenantUsage> => {
  const tenants = new Map<string, Usage>();
  const usageOf = (tenant: unknown) => tenants.get(String(tenant)) ?? NO_USAGE;
  for (const row of storage) {
    tenants.set(String(row["tenant"]), {
      ...usageOf(row["tenant"]),
      storageBytes: Number(row["bytes"]),
    });
  }
  for (const row of month) {
    const egressBytes = Number(row["egress"]);
    const ops = Number(row["ops"]);
    tenants.set(String(row["tenant"]), { ...usageOf(row["tenant"]), egressBytes, ops });
  }
  return [...tenants].map(([tenantId, usage]) => ({ tenantId, ...usage }));
};

const toUsageSourceError = (error: unknown) =>
  error instanceof UsageSourceError ? error : new UsageSourceError({ message: String(error) });

const analyticsUsage = (http: HttpClient.HttpClient, options: AnalyticsOptions) =>
  Effect.gen(function* () {
    const dataset = options.dataset.replace(/[^a-z0-9_]/g, "");
    const storage = yield* runQuery(http, options, storageQuery(dataset));
    const month = yield* runQuery(http, options, monthQuery(dataset));
    return usageByTenant(storage, month);
  }).pipe(Effect.mapError(toUsageSourceError));

export class UsageSource extends Context.Service<
  UsageSource,
  { readonly usage: Effect.Effect<ReadonlyArray<TenantUsage>, UsageSourceError> }
>()("warmbuild/UsageSource") {
  static readonly analyticsEngine = (options: AnalyticsOptions) =>
    Layer.effect(
      UsageSource,
      Effect.gen(function* () {
        const http = yield* HttpClient.HttpClient;
        return { usage: analyticsUsage(http, options) };
      }),
    ).pipe(Layer.provide(FetchHttpClient.layer));

  static readonly fixed = (usage: ReadonlyArray<TenantUsage>) =>
    Layer.succeed(UsageSource, { usage: Effect.succeed(usage) });
}

export interface Quotas {
  readonly quota_storage_bytes: number;
  readonly quota_egress_bytes: number;
  readonly quota_ops: number;
}

// Egress and operations stop the cache for the tenant; storage stops only its writes. The first
// quota used up wins, in that order.
export const overQuota = (usage: Omit<TenantUsage, "tenantId">, quotas: Quotas): Quota | null =>
  usage.egressBytes >= quotas.quota_egress_bytes
    ? "egress"
    : usage.ops >= quotas.quota_ops
      ? "ops"
      : usage.storageBytes >= quotas.quota_storage_bytes
        ? "storage"
        : null;

const sweepTenant = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  tenant: { readonly id: string } & Quotas,
  usage: Usage,
  now: number,
) {
  const over = overQuota(usage, tenant);
  yield* sql`UPDATE tenants
    SET over_quota = ${over}, usage_storage_bytes = ${usage.storageBytes},
      usage_egress_bytes = ${usage.egressBytes}, usage_ops = ${usage.ops},
      usage_swept_at = ${now}
    WHERE id = ${tenant.id}`;
  return over;
});

export const sweepQuotas = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const source = yield* UsageSource;
  const usages = yield* source.usage;
  const usage = new Map(usages.map((tenantUsage) => [tenantUsage.tenantId, tenantUsage]));
  const tenants = yield* sql<
    { id: string } & Quotas
  >`SELECT id, quota_storage_bytes, quota_egress_bytes, quota_ops FROM tenants`;
  const now = Date.now();
  const outcomes = yield* Effect.forEach(tenants, (tenant) =>
    sweepTenant(sql, tenant, usage.get(tenant.id) ?? NO_USAGE, now),
  );
  const flagged = outcomes.filter((over) => over !== null).length;
  return { tenants: tenants.length, flagged };
});
