import { Effect, Layer, Redacted } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { describe, expect, it } from "vitest";
import { analyticsQuery } from "../src/analytics-engine.ts";
import { UsageSource } from "../src/quota-sweep.ts";

interface Sent {
  readonly url: string;
  readonly authorization: string | undefined;
  readonly sql: string | undefined;
}

const account = { accountId: "acct", token: Redacted.make("analytics-token") };

const fakeAnalytics = (reply: (sql: string) => { status: number; body: string }) => {
  const sent: Array<Sent> = [];
  const client = HttpClient.make((request, url) =>
    Effect.sync(() => {
      const sql =
        request.body._tag === "Uint8Array"
          ? new TextDecoder().decode(request.body.body)
          : undefined;
      sent.push({ url: url.toString(), authorization: request.headers.authorization, sql });
      const { status, body } = reply(sql ?? "");
      return HttpClientResponse.fromWeb(request, new Response(body, { status }));
    }),
  );
  return { client, sent };
};

describe("Analytics Engine SQL", () => {
  it("posts the statement to the account's endpoint with its token", async () => {
    const { client, sent } = fakeAnalytics(() => ({
      status: 200,
      body: JSON.stringify({ data: [{ tenant: "t1", n: 3 }], meta: [] }),
    }));
    const rows = await Effect.runPromise(analyticsQuery(client, account)("SELECT 1"));
    expect(rows).toEqual([{ tenant: "t1", n: 3 }]);
    expect(sent).toEqual([
      {
        url: "https://api.cloudflare.com/client/v4/accounts/acct/analytics_engine/sql",
        authorization: "Bearer analytics-token",
        sql: "SELECT 1",
      },
    ]);
  });

  it("fails with the status and the start of Cloudflare's answer", async () => {
    const { client } = fakeAnalytics(() => ({ status: 422, body: `bad query ${"x".repeat(300)}` }));
    const error = await Effect.runPromise(Effect.flip(analyticsQuery(client, account)("SELEC")));
    expect(error._tag).toBe("AnalyticsError");
    expect(error.message).toBe(`analytics 422: bad query ${"x".repeat(190)}`);
  });

  it("fails on an answer without rows", async () => {
    const { client } = fakeAnalytics(() => ({ status: 200, body: JSON.stringify({ errors: [] }) }));
    const error = await Effect.runPromise(Effect.flip(analyticsQuery(client, account)("SELECT 1")));
    expect(error._tag).toBe("AnalyticsError");
  });
});

describe("Quota usage from Analytics Engine", () => {
  it("joins stored bytes with this month's egress and operations per tenant", async () => {
    const { client } = fakeAnalytics((sql) => ({
      status: 200,
      body: JSON.stringify({
        data: sql.includes("AS bytes")
          ? [{ tenant: "t1", bytes: "500" }]
          : [
              { tenant: "t1", egress: 20, ops: 3 },
              { tenant: "t2", egress: "7", ops: "1" },
            ],
      }),
    }));
    const layer = UsageSource.analyticsEngine({ ...account, dataset: "usage" }).pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
    );
    const usage = await Effect.runPromise(
      Effect.flatMap(UsageSource, (source) => source.usage).pipe(Effect.provide(layer)),
    );
    expect(usage).toEqual([
      { tenantId: "t1", storageBytes: 500, egressBytes: 20, ops: 3 },
      { tenantId: "t2", storageBytes: 0, egressBytes: 7, ops: 1 },
    ]);
  });

  it("reports a failed query as a usage error", async () => {
    const { client } = fakeAnalytics(() => ({ status: 500, body: "down" }));
    const layer = UsageSource.analyticsEngine({ ...account, dataset: "usage" }).pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
    );
    const error = await Effect.runPromise(
      Effect.flatMap(UsageSource, (source) => Effect.flip(source.usage)).pipe(
        Effect.provide(layer),
      ),
    );
    expect(error).toMatchObject({ _tag: "UsageSourceError", message: "analytics 500: down" });
  });
});
