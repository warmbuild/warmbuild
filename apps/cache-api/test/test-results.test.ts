import { beforeAll, describe, expect, it } from "@effect/vitest";
import { makeTestApp, seedTenant, session } from "./helpers.ts";
import { post, report } from "./ci-report-fixtures.ts";

describe("test results", () => {
  beforeAll(async () => {
    await seedTenant("2002", "cachers");
  });

  const key = (c: string) => c.repeat(64);
  const target = (
    k: string,
    status: "passed" | "failed" | "partial" | "reused",
    name = "AppTests",
  ) => ({
    target: name,
    configuration: "Test Scheme Action",
    key: k,
    status,
    tests: 12,
    durationMs: 61_000,
    from: null,
  });
  const lookup = (app: ReturnType<typeof makeTestApp>["app"], token: string, keys: Array<string>) =>
    app
      .fetch(
        new Request("http://cache/v1/test-results", {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ keys }),
        }),
      )
      .then(async (r) => {
        const text = await r.text();
        return {
          status: r.status,
          body: (text ? JSON.parse(text) : {}) as {
            results: Array<{ key: string } & Record<string, unknown>>;
          },
        };
      });

  it("records passed targets; the default branch's count everywhere, a pull request's only on its ref", async () => {
    const { app } = makeTestApp();
    const claims = {
      repository_owner_id: "2002",
      repository_owner: "cachers",
      repository: "cachers/app",
    };
    const main = await session(app, { ...claims, event_name: "push", ref: "refs/heads/main" });
    const pr = await session(app, {
      ...claims,
      event_name: "pull_request",
      ref: "refs/pull/9/merge",
    });
    const other = await session(app, {
      ...claims,
      event_name: "pull_request",
      ref: "refs/pull/10/merge",
    });
    const mainJob = {
      ...report().job,
      runId: "100",
      ref: "refs/heads/main",
      event: "push",
      pr: null,
      sha: "m1",
    };
    const mainReport = report({
      job: mainJob,
      testCache: {
        off: null,
        targets: [
          target(key("a"), "passed"),
          target(key("b"), "failed"),
          target(key("c"), "partial"),
        ],
      },
    });
    expect((await post(app, main.token, mainReport)).status).toBe(204);
    expect(
      (
        await post(
          app,
          pr.token,
          report({ testCache: { off: null, targets: [target(key("d"), "passed", "UITests")] } }),
        )
      ).status,
    ).toBe(204);

    const all = [key("a"), key("b"), key("c"), key("d")];
    const fromPr = await lookup(app, pr.token, all);
    expect(fromPr.status).toBe(200);
    expect(fromPr.body.results.map((r) => r.key).sort((a, b) => a.localeCompare(b))).toEqual([
      key("a"),
      key("d"),
    ]);
    expect(fromPr.body.results.find((r) => r.key === key("a"))).toMatchObject({
      target: "AppTests",
      runId: "42",
      sha: "m1",
      ref: "refs/heads/main",
      tests: 12,
      durationMs: 61_000,
    });
    expect((await lookup(app, other.token, all)).body.results.map((r) => r.key)).toEqual([
      key("a"),
    ]);
    expect((await lookup(app, main.token, all)).body.results.map((r) => r.key)).toEqual([key("a")]);

    const target_ = await session(app, {
      ...claims,
      event_name: "pull_request_target",
      ref: "refs/heads/main",
    });
    expect(target_.canWrite).toBe(false);
    expect(
      (
        await post(
          app,
          target_.token,
          report({ testCache: { off: null, targets: [target(key("e"), "passed")] } }),
        )
      ).status,
    ).toBe(204);
    expect(
      (await lookup(app, main.token, [...all, key("e")])).body.results.map((r) => r.key),
    ).toEqual([key("a")]);
    expect((await lookup(app, target_.token, [key("e")])).body.results.map((r) => r.key)).toEqual([
      key("e"),
    ]);

    const elsewhere = await session(app, {
      ...claims,
      repository: "cachers/other",
      event_name: "push",
      ref: "refs/heads/main",
    });
    expect((await lookup(app, elsewhere.token, all)).body.results).toEqual([]);
    expect((await lookup(app, main.token, ["not-a-key"])).status).toBe(400);
  });
});
