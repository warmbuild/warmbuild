import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { FetchHttpClient } from "effect/http";
import { overQuota, UsageSource } from "../src/quota-sweep.ts";

const OPTIONS = { accountId: "account", token: "token", dataset: "warmbuild_usage" };
const QUOTAS = { quota_storage_bytes: 100, quota_egress_bytes: 100, quota_ops: 100 };

const answer = (data: ReadonlyArray<Record<string, string | number>>, status = 200) =>
  new Response(JSON.stringify({ data }), { status });

const fakeAnalytics = (respond: (sql: string) => Response) => {
  const queries: Array<{ url: string; authorization: string | null; sql: string }> = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    const sql = await request.text();
    queries.push({ url: request.url, authorization: request.headers.get("authorization"), sql });
    return respond(sql);
  }) as typeof globalThis.fetch;
  return { fetch, queries };
};

const usageWith = (fetch: typeof globalThis.fetch) =>
  Effect.gen(function* () {
    const source = yield* UsageSource;
    return yield* source.usage;
  }).pipe(
    Effect.provide(UsageSource.analyticsEngine(OPTIONS)),
    Effect.provideService(FetchHttpClient.Fetch, fetch),
  );

describe("the Analytics Engine usage source", () => {
  it.effect("adds each tenant's stored bytes to its month of egress and operations", () =>
    Effect.gen(function* () {
      const analytics = fakeAnalytics((sql) =>
        sql.includes("double14")
          ? answer([{ tenant: "t1", bytes: "40" }])
          : answer([
              { tenant: "t1", egress: 5, ops: 7 },
              { tenant: "t2", egress: "9", ops: "1" },
            ]),
      );
      const usage = yield* usageWith(analytics.fetch);
      expect(usage).toEqual([
        { tenantId: "t1", storageBytes: 40, egressBytes: 5, ops: 7 },
        { tenantId: "t2", storageBytes: 0, egressBytes: 9, ops: 1 },
      ]);
      expect(analytics.queries).toHaveLength(2);
      const [storage] = analytics.queries;
      expect(storage?.url).toBe(
        "https://api.cloudflare.com/client/v4/accounts/account/analytics_engine/sql",
      );
      expect(storage?.authorization).toBe("Bearer token");
      expect(storage?.sql).toBe(
        "SELECT index1 AS tenant, SUM(_sample_interval * double14) AS bytes FROM warmbuild_usage " +
          "WHERE blob1 = 'batch' AND timestamp > NOW() - INTERVAL '14' DAY GROUP BY tenant",
      );
    }),
  );

  it.effect("fails with the status Analytics Engine answered", () =>
    Effect.gen(function* () {
      const analytics = fakeAnalytics(() => answer([], 500));
      const error = yield* Effect.flip(usageWith(analytics.fetch));
      expect(error._tag).toBe("UsageSourceError");
      expect(error.message).toBe("analytics 500");
    }),
  );
});

describe("overQuota", () => {
  it("names the first quota used up: egress, then operations, then storage", () => {
    const usage = { storageBytes: 100, egressBytes: 100, ops: 100 };
    expect(overQuota(usage, QUOTAS)).toBe("egress");
    expect(overQuota({ ...usage, egressBytes: 0 }, QUOTAS)).toBe("ops");
    expect(overQuota({ ...usage, egressBytes: 0, ops: 0 }, QUOTAS)).toBe("storage");
    expect(overQuota({ storageBytes: 0, egressBytes: 0, ops: 0 }, QUOTAS)).toBeNull();
  });
});
