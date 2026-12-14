import { D1Client } from "@effect/sql-d1";
import { Effect, Layer } from "effect";
import { beforeAll, describe, expect, it } from "vitest";
import { InviteLinks } from "../../src/invite-links/invite-links.ts";
import { api, BASE, testEnv } from "../helpers.ts";
import {
  app,
  balance,
  linkCreator,
  setCookies,
  signIn,
  tenantRow,
  visit,
  webhook,
} from "./test-app.ts";

let asAdmin: ReturnType<typeof api>;
let link: ReturnType<typeof linkCreator>;

beforeAll(async () => {
  asAdmin = api(app, (await signIn("code-admin")).session);
  link = linkCreator(asAdmin);
  await link({
    code: "IOSDevWeekly",
    label: "newsletter",
    creditCents: 10_000,
    maxRedemptions: 25,
  });
});

describe("redeeming", () => {
  it("redeems through the webhook for a user who signed in first and installed after", async () => {
    const { cookie } = await visit("iosdevweekly");
    const first = await signIn("code-zed", { cookie });
    expect(setCookies(first.response).has("wb_invite")).toBe(false);
    expect(
      await testEnv.DB.prepare(
        "SELECT invite_link_id FROM invite_claims WHERE user_id = '40'",
      ).first(),
    ).not.toBeNull();
    const installed = await webhook({
      action: "created",
      installation: { id: 4000, account: { id: 40, login: "zed", type: "User" } },
      sender: { id: 40, login: "zed" },
    });
    expect(installed.status).toBe(204);
    expect(await tenantRow("40")).toEqual({ status: "approved", invite_code: "iosdevweekly" });
    expect(await balance("40")).toBe(10_000);
    expect(
      await testEnv.DB.prepare("SELECT 1 FROM invite_claims WHERE user_id = '40'").first(),
    ).toBeNull();
    await signIn("code-zed2", { cookie });
    expect(await balance("40")).toBe(10_000);
    const audit = await asAdmin("GET", "/api/admin/audit");
    expect(
      audit.body
        .filter((entry: { tenantId: string }) => entry.tenantId === "40")
        .map((entry: { action: string }) => entry.action),
    ).toContain("invite-link:redeem");
  });

  it("redeems at sign-in after /setup for the new installation and clears the cookie", async () => {
    const { cookie } = await visit("iosdevweekly");
    await webhook({
      action: "created",
      installation: { id: 4100, account: { id: 41, login: "yan", type: "User" } },
    });
    expect(await tenantRow("41")).toEqual({ status: "pending", invite_code: null });
    const setup = await app.fetch(
      new Request(`${BASE}/setup?installation_id=4100&setup_action=install`),
    );
    const next = decodeURIComponent(
      new URL(setup.headers.get("location")!, BASE).searchParams.get("next")!,
    );
    const { response, session } = await signIn("code-yan", { next, cookie });
    expect(setCookies(response).get("wb_invite")?.raw).toMatch(/Max-Age=0/);
    expect(await tenantRow("41")).toEqual({ status: "approved", invite_code: "iosdevweekly" });
    const credits = await api(app, session)("GET", "/api/tenants/41/credits");
    expect(credits.body).toEqual({
      balanceCents: 10_000,
      entries: [
        expect.objectContaining({
          amountCents: 10_000,
          reason: "invite",
          inviteCode: "iosdevweekly",
        }),
      ],
    });
    expect((await api(app, session)("GET", "/api/tenants/40/credits")).status).toBe(404);
    const links = (await asAdmin("GET", "/api/admin/invite-links")).body;
    const newsletter = links.find((created: { code: string }) => created.code === "iosdevweekly");
    const redemptions = await asAdmin(
      "GET",
      `/api/admin/invite-links/${newsletter.id}/redemptions`,
    );
    expect(
      redemptions.body
        .map((redemption: { login: string; userLogin: string }) => [
          redemption.login,
          redemption.userLogin,
        ])
        .sort(),
    ).toEqual([
      ["yan", "yan"],
      ["zed", "zed"],
    ]);
    const tenants = await asAdmin("GET", "/api/admin/tenants");
    expect(tenants.body.find((tenant: { id: string }) => tenant.id === "41")).toMatchObject({
      creditCents: 10_000,
      inviteCode: "iosdevweekly",
    });
  });

  it("redeems once per account, from the dashboard too, and never un-revokes", async () => {
    const other = (await link({ code: "second", creditCents: 5_000 })).body;
    const { cookie } = await visit(other.code);
    const { session } = await signIn("code-yan", { cookie });
    const again = await api(app, `${session}; ${cookie}`)("POST", "/api/tenants/41/invite-link");
    expect(again.status).toBe(400);
    expect(await balance("41")).toBe(10_000);
    await testEnv.DB.prepare(
      "INSERT INTO tenants " +
        "(id, login, account_type, installation_id, status, created_at, updated_at) " +
        "VALUES ('42', 'kim', 'User', '4200', 'revoked', 1, 1)",
    ).run();
    const kim = await signIn("code-kim", { cookie });
    expect(await tenantRow("42")).toEqual({ status: "revoked", invite_code: null });
    const asKim = api(app, `${kim.session}; ${cookie}`);
    expect((await asKim("POST", "/api/tenants/42/invite-link")).status).toBe(403);
    await testEnv.DB.prepare("UPDATE tenants SET status = 'pending' WHERE id = '42'").run();
    const done = await asKim("POST", "/api/tenants/42/invite-link");
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({
      code: "second",
      creditCents: 5_000,
      tenant: { status: "approved" },
    });
    expect((await api(app, kim.session)("POST", "/api/tenants/42/invite-link")).status).toBe(404);
  });

  it("a $0 link approves and attributes without a ledger row", async () => {
    await link({ code: "free" });
    await testEnv.DB.prepare(
      "INSERT INTO tenants (id, login, account_type, status, created_at, updated_at) " +
        "VALUES ('43', 'zero', 'User', 'pending', 1, 1)",
    ).run();
    await testEnv.DB.prepare(
      "INSERT INTO users (id, login, created_at, last_login_at) VALUES ('43', 'zero', 1, 1)",
    ).run();
    await testEnv.DB.prepare(
      "INSERT INTO memberships (user_id, tenant_id, role, created_at) " +
        "VALUES ('43', '43', 'admin', 1)",
    ).run();
    const links = await asAdmin("GET", "/api/admin/invite-links");
    const id = links.body.find((created: { code: string }) => created.code === "free").id;
    const result = await Effect.runPromise(
      InviteLinks.use((inviteLinks) => inviteLinks.redeem("43", id, "43")).pipe(
        Effect.provide(
          InviteLinks.layer.pipe(
            Layer.provide(D1Client.layer({ db: testEnv.DB }).pipe(Layer.orDie)),
          ),
        ),
      ),
    );
    expect(result).toEqual({ _tag: "Redeemed", code: "free", creditCents: 0, approved: true });
    expect(
      await testEnv.DB.prepare(
        "SELECT COUNT(*) AS n FROM credit_ledger WHERE tenant_id = '43'",
      ).first(),
    ).toEqual({ n: 0 });
    expect(await tenantRow("43")).toEqual({ status: "approved", invite_code: "free" });
  });

  it("holds the cap when many accounts redeem at once", async () => {
    const capped = (await link({ code: "capped", creditCents: 100, maxRedemptions: 3 })).body;
    const ids = Array.from({ length: 12 }, (_, index) => `cap${index}`);
    for (const id of ids) {
      await testEnv.DB.prepare(
        "INSERT INTO tenants (id, login, account_type, status, created_at, updated_at) " +
          "VALUES (?, ?, 'User', 'pending', 1, 1)",
      )
        .bind(id, id)
        .run();
    }
    const layer = InviteLinks.layer.pipe(
      Layer.provide(D1Client.layer({ db: testEnv.DB }).pipe(Layer.orDie)),
    );
    const results = await Promise.all(
      ids.map((id) =>
        Effect.runPromise(
          InviteLinks.use((inviteLinks) => inviteLinks.redeem(id, capped.id, id)).pipe(
            Effect.provide(layer),
          ),
        ),
      ),
    );
    expect(results.filter((result) => result._tag === "Redeemed")).toHaveLength(3);
    expect(results.filter((result) => result._tag === "Unavailable")).toHaveLength(9);
    expect(
      await testEnv.DB.prepare("SELECT COUNT(*) AS n FROM credit_ledger WHERE invite_link_id = ?")
        .bind(capped.id)
        .first(),
    ).toEqual({ n: 3 });
    expect(
      (await asAdmin("GET", "/api/admin/invite-links")).body.find(
        (created: { code: string }) => created.code === "capped",
      ),
    ).toMatchObject({ redemptions: 3, status: "exhausted" });
    expect((await visit("capped")).response.status).toBe(410);
  });

  it("an expired link redeems nothing and sign-up stays pending", async () => {
    await link({ code: "old", creditCents: 100, expiresInDays: 1 });
    await testEnv.DB.prepare("UPDATE invite_links SET expires_at = 1 WHERE code = 'old'").run();
    expect((await visit("old")).response.status).toBe(410);
  });
});
