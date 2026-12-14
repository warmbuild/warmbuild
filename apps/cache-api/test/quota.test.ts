import { D1Client } from "@effect/sql-d1";
import { overQuota, sweepQuotas, UsageSource } from "@warmbuild/backend/quota-sweep";
import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";
import { seedTenant, testEnv } from "./helpers.ts";

const quotas = { quota_storage_bytes: 100, quota_egress_bytes: 1000, quota_ops: 50 };

describe("quotas", () => {
  it("egress and ops win over storage", () => {
    expect(overQuota({ storageBytes: 0, egressBytes: 0, ops: 0 }, quotas)).toBeNull();
    expect(overQuota({ storageBytes: 100, egressBytes: 0, ops: 0 }, quotas)).toBe("storage");
    expect(overQuota({ storageBytes: 100, egressBytes: 0, ops: 50 }, quotas)).toBe("ops");
    expect(overQuota({ storageBytes: 100, egressBytes: 1000, ops: 50 }, quotas)).toBe("egress");
  });

  it("the sweep flags tenants and clears the rest", async () => {
    await seedTenant("q1", "quota-one", { overQuota: "ops" });
    await seedTenant("q2", "quota-two");
    await testEnv.DB.prepare(
      "UPDATE tenants SET quota_egress_bytes = 10 WHERE id IN ('q1', 'q2')",
    ).run();
    const source = UsageSource.fixed([
      { tenantId: "q2", storageBytes: 1, egressBytes: 10, ops: 3 },
    ]);
    await Effect.runPromise(
      sweepQuotas.pipe(
        Effect.provide(
          Layer.mergeAll(source, D1Client.layer({ db: testEnv.DB }).pipe(Layer.orDie)),
        ),
      ),
    );
    const rows = await testEnv.DB.prepare(
      "SELECT id, over_quota, usage_egress_bytes, usage_ops, usage_swept_at " +
        "FROM tenants WHERE id IN ('q1', 'q2') ORDER BY id",
    ).all<{
      id: string;
      over_quota: string | null;
      usage_egress_bytes: number;
      usage_ops: number;
      usage_swept_at: number;
    }>();
    expect(
      rows.results.map((r) => [r.id, r.over_quota, r.usage_egress_bytes, r.usage_ops]),
    ).toEqual([
      ["q1", null, 0, 0],
      ["q2", "egress", 10, 3],
    ]);
    expect(rows.results.every((r) => r.usage_swept_at > 0)).toBe(true);
  });
});
