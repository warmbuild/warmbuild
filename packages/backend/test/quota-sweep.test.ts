import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Redacted } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { overQuota, UsageSource } from "../src/quota-sweep.ts";

const ACCOUNT = { accountId: "account", token: Redacted.make("token"), dataset: "usage" };
const QUOTAS = { quota_storage_bytes: 100, quota_egress_bytes: 100, quota_ops: 100 };

const recordingAnalytics = () => {
  const statements: Array<string> = [];
  const client = HttpClient.make((request) =>
    Effect.sync(() => {
      const body = request.body._tag === "Uint8Array" ? request.body.body : new Uint8Array();
      statements.push(new TextDecoder().decode(body));
      const answer = new Response(JSON.stringify({ data: [] }), { status: 200 });
      return HttpClientResponse.fromWeb(request, answer);
    }),
  );
  return { client, statements };
};

const readUsage = Effect.gen(function* () {
  const source = yield* UsageSource;
  return yield* source.usage;
});

describe("the quota sweep's usage queries", () => {
  it.effect("ask Analytics Engine for 14 days of storage and the month's egress and ops", () =>
    Effect.gen(function* () {
      const analytics = recordingAnalytics();
      const layer = UsageSource.analyticsEngine(ACCOUNT).pipe(
        Layer.provide(Layer.succeed(HttpClient.HttpClient, analytics.client)),
      );
      yield* Effect.provide(readUsage, layer);
      expect(analytics.statements).toEqual([
        "SELECT index1 AS tenant, SUM(_sample_interval * double14) AS bytes FROM usage " +
          "WHERE blob1 = 'batch' AND timestamp > NOW() - INTERVAL '14' DAY GROUP BY tenant",
        "SELECT index1 AS tenant, SUM(_sample_interval * double15) AS egress, " +
          "SUM(_sample_interval * double1) AS ops FROM usage " +
          "WHERE blob1 = 'batch' AND timestamp >= toStartOfMonth(NOW()) GROUP BY tenant",
      ]);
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
