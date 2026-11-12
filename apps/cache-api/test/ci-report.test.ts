import type { CiReport } from "@warmbuild/api/CiReport";
import { beforeAll, describe, expect, it } from "@effect/vitest";
import { makeTestApp, seedTenant, seedToken, exchange, session, testEnv } from "./helpers.ts";

const report = (overrides: Partial<CiReport> = {}): CiReport => ({
  version: 1,
  job: { workflow: "iOS", job: "app", runId: "42", runAttempt: 1, sha: "abc", ref: "refs/pull/7/merge", event: "pull_request", pr: 7, runner: "github-hosted macOS ARM64", xcode: "Xcode 26.6" },
  startedAt: 1_700_000_000_000,
  finishedAt: 1_700_000_600_000,
  cache: { hits: 10, misses: 2, bytesDown: 1000, bytesUp: 0 },
  builds: [],
  tests: [],
  catalogs: [{ path: "App/Assets.xcassets", images: 3, svg: 1, pdf: 0, vectorPreserved: 1, bytes: 1234 }],
  cars: [],
  problems: [],
  ...overrides,
});

const post = (app: ReturnType<typeof makeTestApp>["app"], token: string, body: unknown) =>
  app.fetch(
    new Request("http://cache/v1/ci-report", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );

describe("CI reports", () => {
  beforeAll(async () => {
    await seedTenant("2001", "reporters");
    await seedToken("2001", "wbt_reporter");
  });

  it("stores a CI job's report under its repository, once per job", async () => {
    const { app } = makeTestApp();
    const s = await session(app, { repository_owner_id: "2001", repository_owner: "reporters", repository: "reporters/app", event_name: "pull_request", ref: "refs/pull/7/merge" });
    expect((await post(app, s.token, report())).status).toBe(204);
    expect((await post(app, s.token, report({ finishedAt: 1_700_000_700_000 }))).status).toBe(204);
    const rows = await testEnv.DB.prepare("SELECT repository, ref, job, pr, wall_ms, data FROM ci_reports WHERE tenant_id = '2001'").all<Record<string, unknown>>();
    expect(rows.results).toHaveLength(1);
    expect(rows.results[0]).toMatchObject({ repository: "reporters/app", ref: "refs/pull/7/merge", job: "app", pr: 7, wall_ms: 700_000 });
    expect(JSON.parse(String(rows.results[0]!.data)).catalogs[0].vectorPreserved).toBe(1);
  });

  it("refuses reports from API token sessions, which have no repository", async () => {
    const { app } = makeTestApp();
    const { body } = await exchange(app, { kind: "apiToken", token: "wbt_reporter" });
    expect((await post(app, body.token, report())).status).toBe(400);
  });

  it("refuses malformed reports and reports without a session", async () => {
    const { app } = makeTestApp();
    const s = await session(app, { repository_owner_id: "2001", repository_owner: "reporters", repository: "reporters/app" });
    expect((await post(app, s.token, { ...report(), version: 2 })).status).toBe(400);
    expect((await post(app, s.token, { ...report(), builds: Array.from({ length: 21 }, () => ({})) })).status).toBe(400);
    expect((await post(app, "nope", report())).status).toBe(401);
  });
});
