import { beforeAll, describe, expect, it } from "vitest";
import { type DashboardUsers, signInDashboardUsers } from "../dashboard-users.ts";
import { BASE, makeTestApp, signWebhook, testEnv, type App } from "../helpers.ts";

let app: App;
let as: DashboardUsers;

beforeAll(async () => {
  app = makeTestApp();
  as = await signInDashboardUsers(app);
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
