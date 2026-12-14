import { Context, Effect, Layer, Schema } from "effect";
import { HttpClient } from "effect/http";
import { SqlClient } from "effect/sql";
import { type AnalyticsAccount, analyticsQuery, type AnalyticsRow } from "./analytics-engine.ts";
import type { Quota } from "./tenants.ts";

export interface TenantUsage {
  readonly tenantId: string;
  // Bytes stored in the last 14 days: what the store holds for the tenant, since its lifecycle
  // rule deletes an object 14 days after it was put. Objects it had already are not counted.
  readonly storageBytes: number;
  readonly egressBytes: number;
  readonly ops: number;
}

const usageByTenant = (
  storage: ReadonlyArray<AnalyticsRow>,
  month: ReadonlyArray<AnalyticsRow>,
): ReadonlyArray<TenantUsage> => {
  const byTenant = new Map<string, { storageBytes: number; egressBytes: number; ops: number }>();
  const entry = (t: string) => {
    let e = byTenant.get(t);
    if (!e) byTenant.set(t, (e = { storageBytes: 0, egressBytes: 0, ops: 0 }));
    return e;
  };
  for (const row of storage) entry(String(row.tenant)).storageBytes = Number(row.bytes);
  for (const row of month) {
    const e = entry(String(row.tenant));
    e.egressBytes = Number(row.egress);
    e.ops = Number(row.ops);
  }
  return [...byTenant].map(([tenantId, u]) => ({ tenantId, ...u }));
};

export class UsageSourceError extends Schema.TaggedError<UsageSourceError>()("UsageSourceError", {
  message: Schema.String,
}) {}

export class UsageSource extends Context.Service<
  UsageSource,
  { readonly usage: Effect.Effect<ReadonlyArray<TenantUsage>, UsageSourceError> }
>()("warmbuild/UsageSource") {
  static readonly analyticsEngine = (options: AnalyticsAccount & { readonly dataset: string }) =>
    Layer.effect(
      UsageSource,
      Effect.gen(function* () {
        const query = analyticsQuery(yield* HttpClient.HttpClient, options);
        const ds = options.dataset.replace(/[^a-z0-9_]/g, "");
        const usage = Effect.gen(function* () {
          const storage = yield* query(
            `SELECT index1 AS tenant, SUM(_sample_interval * double14) AS bytes FROM ${ds} WHERE blob1 = 'batch' AND timestamp > NOW() - INTERVAL '14' DAY GROUP BY tenant`,
          );
          const month = yield* query(
            `SELECT index1 AS tenant, SUM(_sample_interval * double15) AS egress, SUM(_sample_interval * double1) AS ops FROM ${ds} WHERE blob1 = 'batch' AND timestamp >= toStartOfMonth(NOW()) GROUP BY tenant`,
          );
          return usageByTenant(storage, month);
        });
        return {
          usage: usage.pipe(
            Effect.mapError((error) => new UsageSourceError({ message: error.message })),
          ),
        };
      }),
    );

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

export const sweepQuotas = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const source = yield* UsageSource;
  const usage = new Map((yield* source.usage).map((u) => [u.tenantId, u]));
  const tenants = yield* sql<
    { id: string } & Quotas
  >`SELECT id, quota_storage_bytes, quota_egress_bytes, quota_ops FROM tenants`;
  const now = Date.now();
  let flagged = 0;
  for (const tenant of tenants) {
    const u = usage.get(tenant.id) ?? { storageBytes: 0, egressBytes: 0, ops: 0 };
    const over = overQuota(u, tenant);
    if (over) flagged++;
    yield* sql`UPDATE tenants SET over_quota = ${over}, usage_storage_bytes = ${u.storageBytes}, usage_egress_bytes = ${u.egressBytes}, usage_ops = ${u.ops}, usage_swept_at = ${now} WHERE id = ${tenant.id}`;
  }
  return { tenants: tenants.length, flagged };
});
