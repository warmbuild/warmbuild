import { sha256Hex } from "@warmbuild/backend/crypto";
import { exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { api, BASE, makeTestApp, signIn, signWebhook, testEnv, type App } from "./helpers.ts";
import { safeNext } from "../src/routes.ts";

let app: App;
let as: Record<"admin" | "alice" | "bob" | "eve", ReturnType<typeof api>>;

beforeAll(async () => {
  app = makeTestApp();
  as = {
    admin: api(app, await signIn(app, "code-admin")),
    alice: api(app, await signIn(app, "code-alice")),
    bob: api(app, await signIn(app, "code-bob")),
    eve: api(app, await signIn(app, "code-eve")),
  };
});

describe("sign-in", () => {
  it("creates the user, pending tenants and memberships with GitHub roles", async () => {
    const me = await as.alice("GET", "/api/me");
    expect(me.status).toBe(200);
    expect(me.body.user.login).toBe("alice");
    expect(me.body.isAdmin).toBe(false);
    expect(me.body.installUrl).toBe("https://github.com/apps/warmbuild-test/installations/new");
    expect(me.body.actionRef).toBe("owner/repo@test");
    expect(
      me.body.tenants.map((t: { login: string; role: string; status: string }) => [
        t.login,
        t.role,
        t.status,
      ]),
    ).toEqual([
      ["acme500", "admin", "pending"],
      ["alice", "admin", "pending"],
    ]);
    expect((await as.bob("GET", "/api/me")).body.tenants).toEqual([
      expect.objectContaining({ login: "acme500", role: "member" }),
    ]);
    expect((await as.admin("GET", "/api/me")).body.isAdmin).toBe(true);
  });

  it("sets a script-readable signed-in hint with no credential in it, and clears it on logout", async () => {
    const start = await app.fetch(new Request(`${BASE}/auth/github/login`));
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
    const nonce = start.headers
      .getSetCookie()
      .find((c) => c.startsWith("wb_oauth="))!
      .split(";")[0]!
      .split("=")[1];
    const r = await app.fetch(
      new Request(
        `${BASE}/auth/github/callback?code=code-alice&state=${encodeURIComponent(state)}`,
        { headers: { cookie: `wb_oauth=${nonce}` } },
      ),
    );
    const hint = r.headers.getSetCookie().find((c) => c.startsWith("wb_signed_in="));
    expect(hint).toMatch(/^wb_signed_in=1; /);
    expect(hint).not.toContain("HttpOnly");
    expect(r.headers.getSetCookie().find((c) => c.startsWith("wb_session="))).toContain("HttpOnly");
    const out = await app.fetch(new Request(`${BASE}/auth/logout`));
    expect(out.headers.getSetCookie()).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^wb_signed_in=; .*Max-Age=0/),
        expect.stringMatching(/^wb_session=; .*Max-Age=0/),
      ]),
    );
  });

  it("refuses a callback whose state does not match the browser's cookie", async () => {
    const start = await app.fetch(new Request(`${BASE}/auth/github/login`));
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
    const r = await app.fetch(
      new Request(
        `${BASE}/auth/github/callback?code=code-alice&state=${encodeURIComponent(state)}`,
        { headers: { cookie: "wb_oauth=other" } },
      ),
    );
    expect(r.status).toBe(400);
    expect(r.headers.getSetCookie().some((c) => c.startsWith("wb_session="))).toBe(false);
  });

  it("sends GitHub to the configured callback and only redirects to local paths", async () => {
    const start = await app.fetch(new Request(`${BASE}/auth/github/login?next=//evil.test/x`));
    const location = new URL(start.headers.get("location")!);
    expect(location.origin).toBe("https://github.com");
    expect(location.searchParams.get("redirect_uri")).toBe("https://web.test/auth/github/callback");
    expect(location.searchParams.get("client_id")).toBe("Iv1.test");
  });

  it("keeps `next` on this site, however a browser would read it", () => {
    expect(safeNext("/app/?installed=7#/team")).toBe("/app/?installed=7#/team");
    expect(safeNext("/auth/mcp?state=abc")).toBe("/auth/mcp?state=abc");
    for (const bad of [
      "//evil.test/x",
      "/\\evil.test",
      "/\t/evil.test",
      "/\n/evil.test",
      "https://evil.test",
      "evil",
      "",
      null,
    ]) {
      expect(safeNext(bad)).toBe("/app/");
    }
  });

  it("sends /setup through sign-in and back to the dashboard", async () => {
    const r = await app.fetch(
      new Request(`${BASE}/setup?installation_id=777&setup_action=install`),
    );
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe(
      `/auth/github/login?next=${encodeURIComponent("/app/?installed=777")}`,
    );
  });

  it("rejects the API without a session, with a forged one, and changes without the CSRF header", async () => {
    expect((await api(app, undefined)("GET", "/api/me")).status).toBe(401);
    expect((await api(app, "wb_session=abc.def")("GET", "/api/me")).status).toBe(401);
    expect(
      (
        await as.alice(
          "POST",
          "/api/tenants/500/tokens",
          { name: "x", canWrite: false, expiresInDays: null },
          false,
        )
      ).status,
    ).toBe(403);
  });

  it("serves the health check through the worker entry", async () => {
    const r = await exports.default.fetch("http://x/api/cli/config");
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({
      githubClientId: "Iv1.test",
      cacheUrl: "https://cache.test",
      actionRef: "owner/repo@test",
    });
  });
});

describe("tenants", () => {
  it("hides other accounts' tenants", async () => {
    expect((await as.eve("GET", "/api/tenants/500")).status).toBe(404);
    expect((await as.eve("GET", "/api/tenants/500/tokens")).status).toBe(404);
    expect((await as.alice("GET", "/api/tenants/600")).status).toBe(404);
    expect((await as.alice("GET", "/api/tenants/500")).body.status).toBe("pending");
  });

  it("lets members make read tokens and only admins make write tokens or revoke", async () => {
    const read = await as.bob("POST", "/api/tenants/500/tokens", {
      name: "laptop",
      canWrite: false,
      expiresInDays: 30,
    });
    expect(read.status).toBe(200);
    expect(read.body.token).toMatch(/^wbt_/);
    const row = await testEnv.DB.prepare("SELECT hash, can_write FROM api_tokens WHERE id = ?")
      .bind(read.body.apiToken.id)
      .first<{ hash: string; can_write: number }>();
    expect(row).toEqual({ hash: await sha256Hex(read.body.token), can_write: 0 });
    expect(
      (
        await as.bob("POST", "/api/tenants/500/tokens", {
          name: "ci",
          canWrite: true,
          expiresInDays: null,
        })
      ).status,
    ).toBe(403);
    const write = await as.alice("POST", "/api/tenants/500/tokens", {
      name: "ci",
      canWrite: true,
      expiresInDays: null,
    });
    expect(write.status).toBe(200);
    const list = await as.bob("GET", "/api/tenants/500/tokens");
    expect(list.body.map((t: { name: string }) => t.name).sort()).toEqual(["ci", "laptop"]);
    expect(JSON.stringify(list.body)).not.toContain("wbt_");
    expect(
      (await as.bob("DELETE", `/api/tenants/500/tokens/${write.body.apiToken.id}`)).status,
    ).toBe(403);
    expect(
      (await as.alice("DELETE", `/api/tenants/500/tokens/${write.body.apiToken.id}`)).status,
    ).toBe(204);
    expect(
      (await as.alice("DELETE", `/api/tenants/500/tokens/${write.body.apiToken.id}`)).status,
    ).toBe(404);
    expect(
      (await as.bob("GET", "/api/tenants/500/tokens")).body.map((t: { name: string }) => t.name),
    ).toEqual(["laptop"]);
  });

  it("lets admins set write rules and validates them", async () => {
    const rules = {
      rules: [
        { repository: "acme500/*", ref: "@default" },
        { repository: "acme500/app", ref: "refs/heads/release/*" },
      ],
    };
    expect((await as.bob("PUT", "/api/tenants/500/rules", rules)).status).toBe(403);
    expect(
      (
        await as.alice("PUT", "/api/tenants/500/rules", {
          rules: [{ repository: "no slash", ref: "main" }],
        })
      ).status,
    ).toBe(400);
    expect((await as.alice("PUT", "/api/tenants/500/rules", rules)).status).toBe(200);
    expect((await as.bob("GET", "/api/tenants/500/rules")).body).toEqual(rules);
  });

  it("shows CI reports per repository with findings, to members only", async () => {
    const report = (n: number, waitMs: number) => ({
      version: 1,
      job: {
        workflow: "iOS",
        job: "app",
        runId: String(100 + n),
        runAttempt: 1,
        sha: "s",
        ref: "refs/heads/main",
        event: "push",
        pr: null,
        runner: "",
        xcode: "Xcode 26.6",
      },
      startedAt: 1_700_000_000_000 + n,
      finishedAt: 1_700_000_600_000 + n,
      cache: null,
      builds: [],
      tests: [
        {
          title: "Test",
          destination: "iPhone 17, iOS Simulator 26.5",
          startedAt: 0,
          wallMs: 200_000,
          waitMs,
          afterMs: 5_000,
          testMs: 100_000,
          passed: 3,
          failed: 0,
          skipped: 0,
          flaky: 0,
          total: 3,
          cases: [],
        },
      ],
      catalogs: [],
      cars: [],
      problems: [],
    });
    for (const [n, wait] of [
      [1, 60_000],
      [2, 70_000],
      [3, 80_000],
    ] as const) {
      await testEnv.DB.prepare(
        "INSERT INTO ci_reports (tenant_id, repository, ref, build, job, sha, event, pr, started_at, wall_ms, data, created_at) VALUES ('500', 'acme/app', 'refs/heads/main', ?, 'app', 's', 'push', NULL, ?, 600000, ?, ?)",
      )
        .bind(`acme/app/${n}/1`, n, JSON.stringify(report(n, wait)), 1_700_000_000_000 + n)
        .run();
    }
    const repos = await as.bob("GET", "/api/tenants/500/repositories");
    expect(repos.body).toEqual([{ repository: "acme/app", reports: 3, lastAt: 1_700_000_000_003 }]);
    const insights = await as.bob("GET", "/api/tenants/500/insights?repository=acme%2Fapp");
    expect(insights.status).toBe(200);
    expect(insights.body.jobs.map((j: { runId: string }) => j.runId)).toEqual([
      "103",
      "102",
      "101",
    ]);
    expect(insights.body.split.waiting).toBe(75_000);
    expect(insights.body.findings[0]).toMatchObject({ kind: "simulator-wait", saveMs: 60_000 });
    expect(insights.body.latest.job.runId).toBe("103");
    expect((await as.eve("GET", "/api/tenants/500/insights?repository=acme%2Fapp")).status).toBe(
      404,
    );
    expect((await as.eve("GET", "/api/tenants/500/repositories")).status).toBe(404);
  });

  it("groups crashes across jobs and serves one crash's full report, to members only", async () => {
    const frames = [
      {
        module: "libsystem_kernel.dylib",
        symbol: "__pthread_kill",
        file: null,
        line: null,
        own: false,
      },
      {
        module: "App.debug.dylib",
        symbol: "CartStore.applyCoupon(_:)",
        file: "CartStore.swift",
        line: 88,
        own: true,
      },
    ];
    const crash = {
      process: "App",
      bundleId: "com.acme.app",
      version: "1 (1)",
      at: 1,
      exception: "EXC_BREAKPOINT (SIGTRAP)",
      reason: "Fatal error: Index out of range",
      thread: "com.apple.main-thread",
      frames,
      test: "AppTests/CartTests/testCoupon",
      signature: "x",
      source: "result bundle",
      symbolication: { status: "full", ms: 10, dsymutil: false, note: "" },
      text: "Thread 0 Crashed:\n0 App.debug.dylib CartStore.applyCoupon(_:) (CartStore.swift:88)",
    };
    const report = (n: number, pr: number | null) => ({
      version: 1,
      job: {
        workflow: "iOS",
        job: "app",
        runId: String(200 + n),
        runAttempt: 1,
        sha: "s",
        ref: pr ? `refs/pull/${pr}/merge` : "refs/heads/main",
        event: "push",
        pr,
        runner: "",
        xcode: "Xcode 26.6",
      },
      startedAt: 1_700_000_000_000 + n,
      finishedAt: 1_700_000_600_000 + n,
      cache: null,
      builds: [],
      tests: [],
      catalogs: [],
      cars: [],
      problems: [],
      crashes: [{ ...crash, frames: frames.map((f) => (f.line ? { ...f, line: f.line + n } : f)) }],
    });
    for (const [n, pr] of [
      [1, null],
      [2, 7],
    ] as const) {
      await testEnv.DB.prepare(
        "INSERT INTO ci_reports (tenant_id, repository, ref, build, job, sha, event, pr, started_at, wall_ms, data, created_at) VALUES ('500', 'acme/crashy', 'r', ?, 'app', 's', 'push', NULL, ?, 600000, ?, ?)",
      )
        .bind(`acme/crashy/${n}/1`, n, JSON.stringify(report(n, pr)), 1_700_000_000_000 + n)
        .run();
    }
    const insights = await as.bob("GET", "/api/tenants/500/insights?repository=acme%2Fcrashy");
    expect(insights.status).toBe(200);
    expect(insights.body.crashes).toHaveLength(1);
    expect(insights.body.crashes[0]).toMatchObject({
      process: "App",
      jobs: 2,
      onPullRequests: 1,
      tests: ["AppTests/CartTests/testCoupon"],
    });
    expect(insights.body.crashes[0].occurrences.map((o: { runId: string }) => o.runId)).toEqual([
      "202",
      "201",
    ]);
    // Lists carry no crash texts; the crash route does.
    expect(insights.body.latest.crashes[0].text).toBeUndefined();
    const id = insights.body.jobs[0].id;
    const one = await as.bob("GET", `/api/tenants/500/ci-reports/${id}/crashes/0`);
    expect(one.status).toBe(200);
    expect(one.body).toMatchObject({
      repository: "acme/crashy",
      index: 0,
      job: { runId: "202" },
      crash: { process: "App" },
    });
    expect(one.body.crash.text).toContain("CartStore.swift:88");
    expect((await as.bob("GET", `/api/tenants/500/ci-reports/${id}/crashes/3`)).status).toBe(404);
    expect((await as.eve("GET", `/api/tenants/500/ci-reports/${id}/crashes/0`)).status).toBe(404);
  });

  it("returns usage stats", async () => {
    const stats = await as.bob("GET", "/api/tenants/500/stats");
    expect(stats.body.timeSavedMs).toBe(2000);
    expect(stats.body.days).toHaveLength(1);
  });
});

describe("admin", () => {
  it("is for the admin only", async () => {
    expect((await as.alice("GET", "/api/admin/tenants")).status).toBe(403);
    expect(
      (await as.alice("POST", "/api/admin/tenants/500/status", { status: "approved" })).status,
    ).toBe(403);
    expect((await as.alice("GET", "/api/admin/audit")).status).toBe(403);
  });

  it("approves, sets quotas and revokes, with an audit entry for each", async () => {
    const list = await as.admin("GET", "/api/admin/tenants");
    expect(list.body.find((t: { id: string }) => t.id === "500")).toMatchObject({
      status: "pending",
      members: 2,
    });
    expect(
      (await as.admin("POST", "/api/admin/tenants/500/status", { status: "approved" })).body.status,
    ).toBe("approved");
    expect((await as.alice("GET", "/api/me")).body.tenants[0].status).toBe("approved");
    const quotas = { storageBytes: 1e9, egressBytes: 2e9, ops: 1000 };
    expect((await as.admin("PUT", "/api/admin/tenants/500/quotas", quotas)).body.quotas).toEqual(
      quotas,
    );
    expect(
      (await as.admin("PUT", "/api/admin/tenants/500/quotas", { ...quotas, ops: -1 })).status,
    ).toBe(400);
    expect(
      (await as.admin("POST", "/api/admin/tenants/500/status", { status: "revoked" })).body.status,
    ).toBe("revoked");
    expect(
      (await as.admin("POST", "/api/admin/tenants/nope/status", { status: "approved" })).status,
    ).toBe(404);
    // The admin sees every tenant, members or not.
    expect((await as.admin("GET", "/api/tenants/600")).status).toBe(200);
    const audit = await as.admin("GET", "/api/admin/audit");
    expect(
      audit.body
        .filter((e: { tenantId: string }) => e.tenantId === "500")
        .map((e: { action: string }) => e.action),
    ).toEqual(["status:revoked", "set-quotas", "status:approved"]);
    expect(audit.body.find((e: { tenantId: string }) => e.tenantId === "500")).toMatchObject({
      adminId: "1",
      adminLogin: "boss",
    });
  });
});

describe("GitHub webhook", () => {
  const send = async (event: string, payload: unknown, secret = "test-webhook-secret") => {
    const body = JSON.stringify(payload);
    return app.fetch(
      new Request(`${BASE}/github/webhook`, {
        method: "POST",
        headers: {
          "x-github-event": event,
          "x-hub-signature-256": await signWebhook(secret, body),
          "content-type": "application/json",
        },
        body,
      }),
    );
  };
  const installation = { id: 900, account: { id: 900, login: "newco", type: "Organization" } };

  it("rejects bad signatures", async () => {
    expect((await send("installation", { action: "created", installation }, "wrong")).status).toBe(
      401,
    );
    expect(await testEnv.DB.prepare("SELECT id FROM tenants WHERE id = '900'").first()).toBeNull();
  });

  it("creates a pending tenant on install and drops the installation on uninstall", async () => {
    expect((await send("installation", { action: "created", installation })).status).toBe(204);
    expect(
      await testEnv.DB.prepare(
        "SELECT status, installation_id FROM tenants WHERE id = '900'",
      ).first(),
    ).toEqual({ status: "pending", installation_id: "900" });
    expect(
      (await send("installation_repositories", { action: "added", installation })).status,
    ).toBe(204);
    expect((await send("installation", { action: "deleted", installation })).status).toBe(204);
    expect(
      await testEnv.DB.prepare(
        "SELECT status, installation_id FROM tenants WHERE id = '900'",
      ).first(),
    ).toEqual({ status: "pending", installation_id: null });
  });
});

describe("CLI login", () => {
  it("trades a GitHub token for a read-only API token", async () => {
    const r = await api(app, undefined)(
      "POST",
      "/api/cli/login",
      { githubToken: "gho_bob" },
      false,
    );
    expect(r.status).toBe(200);
    expect(r.body.tenant).toBe("acme500");
    const row = await testEnv.DB.prepare(
      "SELECT can_write, tenant_id FROM api_tokens WHERE hash = ?",
    )
      .bind(await sha256Hex(r.body.token))
      .first();
    expect(row).toEqual({ can_write: 0, tenant_id: "500" });
  });

  it("gives a write token to an account admin who asks, and to nobody else", async () => {
    expect(
      (
        await api(app, undefined)(
          "POST",
          "/api/cli/login",
          { githubToken: "gho_bob", write: true },
          false,
        )
      ).status,
    ).toBe(403);
    const r = await api(app, undefined)(
      "POST",
      "/api/cli/login",
      { githubToken: "gho_alice", tenant: "acme500", write: true },
      false,
    );
    expect(r.status).toBe(200);
    const row = await testEnv.DB.prepare("SELECT can_write FROM api_tokens WHERE hash = ?")
      .bind(await sha256Hex(r.body.token))
      .first();
    expect(row).toEqual({ can_write: 1 });
  });

  it("asks which account when there are several, and refuses bad GitHub tokens", async () => {
    const several = await api(app, undefined)(
      "POST",
      "/api/cli/login",
      { githubToken: "gho_alice" },
      false,
    );
    expect(several.status).toBe(409);
    expect(several.body.tenants.sort()).toEqual(["acme500", "alice"]);
    expect(
      (
        await api(app, undefined)(
          "POST",
          "/api/cli/login",
          { githubToken: "gho_alice", tenant: "ALICE" },
          false,
        )
      ).body.tenant,
    ).toBe("alice");
    expect(
      (await api(app, undefined)("POST", "/api/cli/login", { githubToken: "gho_nobody" }, false))
        .status,
    ).toBe(401);
    // A token GitHub issued to another app signs nobody in, whoever it belongs to.
    expect(
      (
        await api(app, undefined)(
          "POST",
          "/api/cli/login",
          { githubToken: "ghu_other_alice", tenant: "acme500", write: true },
          false,
        )
      ).status,
    ).toBe(401);
    const other = await api(app, undefined)(
      "POST",
      "/api/cli/login",
      { githubToken: "gho_eve", tenant: "acme500" },
      false,
    );
    expect(other.status).toBe(403);
    expect(other.body.message).toBe("no access to acme500; you can use: acme600");
  });
});

describe("a member an admin revoked", () => {
  it("loses the dashboard's routes for the account, tokens included", async () => {
    expect((await as.bob("GET", "/api/tenants/500")).status).toBe(200);
    await testEnv.DB.prepare(
      "INSERT INTO access_blocks (tenant_id, user_id, blocked_by, blocked_at) VALUES ('500', '11', '10', ?)",
    )
      .bind(Date.now())
      .run();
    try {
      expect((await as.bob("GET", "/api/tenants/500")).status).toBe(404);
      expect(
        (
          await as.bob("POST", "/api/tenants/500/tokens", {
            name: "after the revoke",
            canWrite: false,
            expiresInDays: 30,
          })
        ).status,
      ).toBe(404);
      expect(
        (await as.bob("GET", "/api/me")).body.tenants.map((t: { id: string }) => t.id),
      ).not.toContain("500");
      // Admins are not revoked on the team page: a block left from before does not lock one out.
      expect((await as.alice("GET", "/api/tenants/500")).status).toBe(200);
    } finally {
      await testEnv.DB.prepare(
        "DELETE FROM access_blocks WHERE tenant_id = '500' AND user_id = '11'",
      ).run();
    }
  });
});
