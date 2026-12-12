import { sha256Hex } from "@warmbuild/backend/crypto";
import { beforeAll, describe, expect, it } from "@effect/vitest";
import { exchange, makeTestApp, seedTenant, session, testEnv } from "./helpers.ts";

// A developer's token limited to some repositories (migrations/0005_team_access.sql): it reads the
// cache while GitHub or an invite still grants one of them, never writes, and sees only their reports.
const now = () => Date.now();
const report = {
  version: 1,
  job: {
    workflow: "iOS",
    job: "app",
    runId: "42",
    runAttempt: 1,
    sha: "abc",
    ref: "refs/heads/main",
    event: "push",
    pr: null,
    runner: "macOS",
    xcode: "Xcode 26.6",
  },
  startedAt: 1_700_000_000_000,
  finishedAt: 1_700_000_600_000,
  cache: { hits: 10, misses: 2, bytesDown: 1000, bytesUp: 0 },
  builds: [],
  tests: [],
  catalogs: [],
  cars: [],
  problems: [],
};
const seedScoped = async (token: string, userId: string, canWrite = false) => {
  await testEnv.DB.prepare(
    "INSERT OR IGNORE INTO users (id, login, created_at, last_login_at) VALUES (?, ?, ?, ?)",
  )
    .bind(userId, `dev${userId}`, now(), now())
    .run();
  await testEnv.DB.prepare(
    "INSERT INTO api_tokens (id, tenant_id, user_id, name, hash, can_write, created_at, scope) VALUES (?, '3001', ?, 'dev', ?, ?, ?, 'repositories')",
  )
    .bind(crypto.randomUUID(), userId, await sha256Hex(token), canWrite ? 1 : 0, now())
    .run();
};
const grant = (
  userId: string,
  repository: string,
  options: { source?: string; expiresAt?: number | null; revoked?: boolean } = {},
) =>
  testEnv.DB.prepare(
    "INSERT OR REPLACE INTO repo_access (tenant_id, user_id, repository, source, created_at, checked_at, expires_at, revoked_at) VALUES ('3001', ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(
      userId,
      repository,
      options.source ?? "github",
      now(),
      now(),
      options.expiresAt ?? null,
      options.revoked ? now() : null,
    )
    .run();

beforeAll(async () => {
  await seedTenant("3001", "teamco");
});

describe("repository tokens", () => {
  it("reads only while some access is live, and never writes", async () => {
    const { app } = makeTestApp();
    await seedScoped("wbt_dev1", "d1", true);
    expect((await exchange(app, { kind: "apiToken", token: "wbt_dev1" })).status).toBe(401);
    await grant("d1", "teamco/app");
    const ok = await exchange(app, { kind: "apiToken", token: "wbt_dev1" });
    expect(ok.status).toBe(200);
    expect(ok.body.canWrite).toBe(false);
    await grant("d1", "teamco/app", { revoked: true });
    await grant("d1", "teamco/other", { source: "invite", expiresAt: now() - 1 });
    const ended = await exchange(app, { kind: "apiToken", token: "wbt_dev1" });
    expect(ended.status).toBe(401);
    expect(JSON.stringify(ended.body)).toContain("run warmbuild login");
  });

  it("stops when an admin revoked the developer, whatever GitHub says", async () => {
    const { app } = makeTestApp();
    await seedScoped("wbt_dev2", "d2");
    await grant("d2", "teamco/app");
    expect((await exchange(app, { kind: "apiToken", token: "wbt_dev2" })).status).toBe(200);
    await testEnv.DB.prepare(
      "INSERT INTO access_blocks (tenant_id, user_id, blocked_by, blocked_at) VALUES ('3001', 'd2', 'admin', ?)",
    )
      .bind(now())
      .run();
    expect((await exchange(app, { kind: "apiToken", token: "wbt_dev2" })).status).toBe(401);
  });

  it("serves the reports of its repositories only", async () => {
    const { app } = makeTestApp();
    await seedScoped("wbt_dev3", "d3");
    await grant("d3", "teamco/app");
    for (const repository of ["teamco/app", "teamco/secret"]) {
      const ci = await session(app, {
        repository_owner_id: "3001",
        repository_owner: "teamco",
        repository,
        event_name: "push",
        ref: "refs/heads/main",
      });
      const response = await app.fetch(
        new Request("http://cache/v1/ci-report", {
          method: "POST",
          headers: { authorization: `Bearer ${ci.token}`, "content-type": "application/json" },
          body: JSON.stringify(report),
        }),
      );
      expect(response.status).toBe(204);
    }
    const { body } = await exchange(app, { kind: "apiToken", token: "wbt_dev3" });
    const get = async (path: string) => {
      const r = await app.fetch(
        new Request(`http://cache${path}`, { headers: { authorization: `Bearer ${body.token}` } }),
      );
      return { status: r.status, body: (await r.json()) as any };
    };
    expect(
      (await get("/v1/repositories")).body.map((r: { repository: string }) => r.repository),
    ).toEqual(["teamco/app"]);
    expect((await get("/v1/insights?repository=teamco/secret")).status).toBe(400);
    expect((await get("/v1/tests?repository=teamco/secret&kind=slow")).status).toBe(400);
    expect((await get("/v1/branch-failures?repository=teamco/secret&branch=main")).status).toBe(
      400,
    );
    expect((await get("/v1/branch-failures?repository=teamco/app&branch=main")).status).toBe(200);
    expect((await get("/v1/test-hints?repository=teamco/secret")).body).toEqual({
      failing: [],
      flaky: [],
    });
    const id = (repository: string) =>
      testEnv.DB.prepare("SELECT id FROM ci_reports WHERE repository = ?")
        .bind(repository)
        .first<{ id: number }>();
    expect((await get(`/v1/ci-reports/${(await id("teamco/app"))!.id}`)).status).toBe(200);
    expect((await get(`/v1/ci-reports/${(await id("teamco/secret"))!.id}`)).status).toBe(404);
  });

  it("reads the whole account through an invite for *", async () => {
    const { app } = makeTestApp();
    await seedScoped("wbt_dev4", "d4");
    await grant("d4", "*", { source: "invite", expiresAt: now() + 86_400_000 });
    const { body } = await exchange(app, { kind: "apiToken", token: "wbt_dev4" });
    const r = await app.fetch(
      new Request("http://cache/v1/repositories", {
        headers: { authorization: `Bearer ${body.token}` },
      }),
    );
    expect(
      ((await r.json()) as Array<{ repository: string }>).map((x) => x.repository).sort(),
    ).toEqual(["teamco/app", "teamco/secret"]);
  });
});
