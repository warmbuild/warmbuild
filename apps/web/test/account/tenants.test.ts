import { sha256Hex } from "@warmbuild/backend/crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { type DashboardUsers, signInDashboardUsers } from "../dashboard-users.ts";
import { makeTestApp, testEnv } from "../helpers.ts";

let as: DashboardUsers;

beforeAll(async () => {
  as = await signInDashboardUsers(makeTestApp());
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
    expect(list.body.map((token: { name: string }) => token.name).sort()).toEqual(["ci", "laptop"]);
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
      (await as.bob("GET", "/api/tenants/500/tokens")).body.map(
        (token: { name: string }) => token.name,
      ),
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

  it("returns usage stats", async () => {
    const stats = await as.bob("GET", "/api/tenants/500/stats");
    expect(stats.body.timeSavedMs).toBe(2000);
    expect(stats.body.days).toHaveLength(1);
  });
});

describe("a member an admin revoked", () => {
  it("loses the dashboard's routes for the account, tokens included", async () => {
    expect((await as.bob("GET", "/api/tenants/500")).status).toBe(200);
    await testEnv.DB.prepare(
      "INSERT INTO access_blocks (tenant_id, user_id, blocked_by, blocked_at) " +
        "VALUES ('500', '11', '10', ?)",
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
        (await as.bob("GET", "/api/me")).body.tenants.map((tenant: { id: string }) => tenant.id),
      ).not.toContain("500");
      expect((await as.alice("GET", "/api/tenants/500")).status).toBe(200);
    } finally {
      await testEnv.DB.prepare(
        "DELETE FROM access_blocks WHERE tenant_id = '500' AND user_id = '11'",
      ).run();
    }
  });
});
