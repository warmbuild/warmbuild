import { beforeAll, describe, expect, it } from "vitest";
import { api, testEnv } from "../helpers.ts";
import { app, linkCreator, signIn, tenantRow, visit, webhook } from "./test-app.ts";

let asAdmin: ReturnType<typeof api>;
let link: ReturnType<typeof linkCreator>;

beforeAll(async () => {
  asAdmin = api(app, (await signIn("code-admin")).session);
  link = linkCreator(asAdmin);
});

describe("invite links in the admin panel", () => {
  it("creates links with custom or generated codes, and validates them", async () => {
    const custom = await link({
      code: "IOSDevWeekly",
      label: "newsletter",
      creditCents: 10_000,
      maxRedemptions: 25,
    });
    expect(custom.status).toBe(200);
    expect(custom.body).toMatchObject({
      code: "iosdevweekly",
      url: "https://web.test/r/iosdevweekly",
      label: "newsletter",
      creditCents: 10_000,
      maxRedemptions: 25,
      redemptions: 0,
      status: "active",
      expiresAt: null,
    });
    const generated = await link({ label: "twitter" });
    expect(generated.body.code).toMatch(/^[a-z2-9]{8}$/);
    expect((await link({ code: "iosdevweekly" })).status).toBe(400);
    expect((await link({ code: "-bad" })).status).toBe(400);
    expect((await link({ code: "a b" })).status).toBe(400);
    expect((await link({ maxRedemptions: 0 })).status).toBe(400);
    const alice = api(app, (await signIn("code-alice")).session);
    expect((await alice("GET", "/api/admin/invite-links")).status).toBe(403);
    expect(
      (
        await alice("POST", "/api/admin/invite-links", {
          code: "mine",
          label: "",
          creditCents: 1,
          maxRedemptions: 1,
          expiresInDays: null,
        })
      ).status,
    ).toBe(403);
    const list = await asAdmin("GET", "/api/admin/invite-links");
    expect(list.body.map((created: { code: string }) => created.code)).toEqual(
      expect.arrayContaining(["iosdevweekly", generated.body.code]),
    );
  });

  it("disables and enables a link", async () => {
    const janeLink = (await link({ code: "jane-acme" })).body;
    expect(
      (await asAdmin("POST", `/api/admin/invite-links/${janeLink.id}/active`, { active: false }))
        .body.status,
    ).toBe("disabled");
    expect((await visit("jane-acme")).response.status).toBe(410);
    expect(
      (await asAdmin("POST", `/api/admin/invite-links/${janeLink.id}/active`, { active: true }))
        .body.status,
    ).toBe("active");
    expect(
      (await asAdmin("POST", "/api/admin/invite-links/nope/active", { active: true })).status,
    ).toBe(404);
  });
});

describe("visiting a link", () => {
  it(
    "sets a signed, HttpOnly cookie and goes on to the landing page, " +
      "or the dashboard when signed in",
    async () => {
      const { response, raw } = await visit("IOSDEVWEEKLY");
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe("/?invite=iosdevweekly");
      expect(raw).toMatch(
        /^wb_invite=[\w-]+\.[\w-]+; Path=\/; Max-Age=604800; HttpOnly; SameSite=Lax; Secure$/,
      );
      const signedIn = await visit("iosdevweekly", "wb_signed_in=1");
      expect(signedIn.response.headers.get("location")).toBe("/app/");
    },
  );

  it("explains a link it cannot use and still offers sign-up", async () => {
    const { response } = await visit("no-such-link");
    expect(response.status).toBe(404);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(await response.text()).toContain("Sign up with GitHub");
    expect((await visit("%ZZ")).response.status).toBe(404);
  });

  it("shows the invite in /api/me while the cookie is there", async () => {
    const { cookie } = await visit("iosdevweekly");
    const { session } = await signIn("code-bob");
    expect((await api(app, `${session}; ${cookie}`)("GET", "/api/me")).body.invite).toEqual({
      code: "iosdevweekly",
      creditCents: 10_000,
    });
    expect((await api(app, session)("GET", "/api/me")).body.invite).toBeNull();
    expect(
      (await api(app, `${session}; wb_invite=forged.sig`)("GET", "/api/me")).body.invite,
    ).toBeNull();
  });
});

describe("auto-approve", () => {
  it("is an admin setting that approves new installations, with an audit entry", async () => {
    expect((await asAdmin("GET", "/api/admin/settings")).body).toEqual({ autoApprove: false });
    expect((await asAdmin("PUT", "/api/admin/settings", { autoApprove: true })).body).toEqual({
      autoApprove: true,
    });
    await webhook({
      action: "created",
      installation: { id: 4400, account: { id: 44, login: "open", type: "Organization" } },
    });
    expect(await tenantRow("44")).toEqual({ status: "approved", invite_code: null });
    await testEnv.DB.prepare("UPDATE tenants SET status = 'revoked' WHERE id = '44'").run();
    await webhook({
      action: "created",
      installation: { id: 4401, account: { id: 44, login: "open", type: "Organization" } },
    });
    expect(await tenantRow("44")).toEqual({ status: "revoked", invite_code: null });
    const audit = (await asAdmin("GET", "/api/admin/audit")).body;
    expect(
      audit.filter(
        (entry: { tenantId: string; action: string }) =>
          entry.tenantId === "44" && entry.action === "status:approved",
      ),
    ).toHaveLength(1);
    expect(audit.some((entry: { action: string }) => entry.action === "settings")).toBe(true);
    const alice = api(app, (await signIn("code-alice")).session);
    expect((await alice("PUT", "/api/admin/settings", { autoApprove: false })).status).toBe(403);
    await asAdmin("PUT", "/api/admin/settings", { autoApprove: false });
  });
});
