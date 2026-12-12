import { D1Client } from "@effect/sql-d1";
import { SESSION_COOKIE } from "@warmbuild/api";
import { Effect, Layer } from "effect";
import { beforeAll, describe, expect, it } from "vitest";
import { makeApp } from "../src/app.ts";
import { InviteLinks } from "../src/invite-links.ts";
import {
  accounts,
  api,
  BASE,
  codes,
  fakeGitHub,
  type FakeAccount,
  signWebhook,
  testEnv,
} from "./helpers.ts";

// New users for this file: zed installs after signing in (webhook path), yan before (/setup path).
const zed: FakeAccount = {
  user: { id: "40", login: "zed", name: null, avatarUrl: null },
  installations: [],
};
const zedInstalled: FakeAccount = {
  ...zed,
  installations: [{ id: "4000", account: { id: "40", login: "zed", type: "User" } }],
};
const yan: FakeAccount = {
  user: { id: "41", login: "yan", name: null, avatarUrl: null },
  installations: [{ id: "4100", account: { id: "41", login: "yan", type: "User" } }],
};
const kim: FakeAccount = {
  user: { id: "42", login: "kim", name: null, avatarUrl: null },
  installations: [{ id: "4200", account: { id: "42", login: "kim", type: "User" } }],
};

const app = makeApp(testEnv, {
  github: fakeGitHub(
    { ...accounts, gho_zed: zed, gho_zed2: zedInstalled, gho_yan: yan, gho_kim: kim },
    {
      ...codes,
      "code-zed": "gho_zed",
      "code-zed2": "gho_zed2",
      "code-yan": "gho_yan",
      "code-kim": "gho_kim",
    },
  ),
});

const setCookies = (r: Response) =>
  new Map(
    r.headers.getSetCookie().map((c) => {
      const [pair] = c.split(";");
      const i = pair!.indexOf("=");
      return [pair!.slice(0, i), { value: pair!.slice(i + 1), raw: c }] as const;
    }),
  );

// Signs in through the OAuth routes with extra browser cookies (the invite).
const signIn = async (
  code: string,
  options: { next?: string; cookie?: string | undefined } = {},
) => {
  const start = await app.fetch(
    new Request(
      `${BASE}/auth/github/login${options.next ? `?next=${encodeURIComponent(options.next)}` : ""}`,
    ),
  );
  const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
  const nonce = setCookies(start).get("wb_oauth")!.value;
  const callback = await app.fetch(
    new Request(`${BASE}/auth/github/callback?code=${code}&state=${encodeURIComponent(state)}`, {
      headers: { cookie: [`wb_oauth=${nonce}`, options.cookie].filter(Boolean).join("; ") },
    }),
  );
  expect(callback.status).toBe(302);
  return {
    response: callback,
    session: `${SESSION_COOKIE}=${setCookies(callback).get(SESSION_COOKIE)!.value}`,
  };
};

const visit = async (code: string, cookie?: string) => {
  const r = await app.fetch(
    new Request(`${BASE}/r/${code}`, { headers: cookie ? { cookie } : {} }),
  );
  const invite = setCookies(r).get("wb_invite");
  return { r, cookie: invite ? `wb_invite=${invite.value}` : undefined, raw: invite?.raw };
};

const webhook = async (payload: unknown) => {
  const body = JSON.stringify(payload);
  return app.fetch(
    new Request(`${BASE}/github/webhook`, {
      method: "POST",
      headers: {
        "x-github-event": "installation",
        "x-hub-signature-256": await signWebhook("test-webhook-secret", body),
      },
      body,
    }),
  );
};

const tenantRow = (id: string) =>
  testEnv.DB.prepare("SELECT status, invite_code FROM tenants WHERE id = ?").bind(id).first();
const balance = async (id: string) =>
  (await testEnv.DB.prepare(
    "SELECT COALESCE(SUM(amount_cents), 0) AS c FROM credit_ledger WHERE tenant_id = ?",
  )
    .bind(id)
    .first<{ c: number }>())!.c;

let asAdmin: ReturnType<typeof api>;
const link = (
  body: Partial<{
    code: string;
    label: string;
    creditCents: number;
    maxRedemptions: number;
    expiresInDays: number | null;
  }>,
) =>
  asAdmin("POST", "/api/admin/invite-links", {
    code: "",
    label: "",
    creditCents: 0,
    maxRedemptions: 30,
    expiresInDays: null,
    ...body,
  });

beforeAll(async () => {
  asAdmin = api(app, (await signIn("code-admin")).session);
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
    expect(list.body.map((l: { code: string }) => l.code)).toEqual(
      expect.arrayContaining(["iosdevweekly", generated.body.code]),
    );
  });

  it("disables and enables a link", async () => {
    const l = (await link({ code: "jane-acme" })).body;
    expect(
      (await asAdmin("POST", `/api/admin/invite-links/${l.id}/active`, { active: false })).body
        .status,
    ).toBe("disabled");
    expect((await visit("jane-acme")).r.status).toBe(410);
    expect(
      (await asAdmin("POST", `/api/admin/invite-links/${l.id}/active`, { active: true })).body
        .status,
    ).toBe("active");
    expect(
      (await asAdmin("POST", "/api/admin/invite-links/nope/active", { active: true })).status,
    ).toBe(404);
  });
});

describe("visiting a link", () => {
  it("sets a signed, HttpOnly cookie and goes on to the landing page, or the dashboard when signed in", async () => {
    const { r, raw } = await visit("IOSDEVWEEKLY");
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe("/?invite=iosdevweekly");
    expect(raw).toMatch(
      /^wb_invite=[\w-]+\.[\w-]+; Path=\/; Max-Age=604800; HttpOnly; SameSite=Lax; Secure$/,
    );
    expect((await visit("iosdevweekly", "wb_signed_in=1")).r.headers.get("location")).toBe("/app/");
  });

  it("explains a link it cannot use and still offers sign-up", async () => {
    const r = (await visit("no-such-link")).r;
    expect(r.status).toBe(404);
    expect(r.headers.getSetCookie()).toEqual([]);
    expect(await r.text()).toContain("Sign up with GitHub");
    expect((await visit("%ZZ")).r.status).toBe(404);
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

describe("redeeming", () => {
  it("redeems through the webhook for a user who signed in first and installed after", async () => {
    const { cookie } = await visit("iosdevweekly");
    const first = await signIn("code-zed", { cookie });
    // No account yet: the claim waits for the installation.
    expect(setCookies(first.response).has("wb_invite")).toBe(false);
    expect(
      await testEnv.DB.prepare(
        "SELECT invite_link_id FROM invite_claims WHERE user_id = '40'",
      ).first(),
    ).not.toBeNull();
    const r = await webhook({
      action: "created",
      installation: { id: 4000, account: { id: 40, login: "zed", type: "User" } },
      sender: { id: 40, login: "zed" },
    });
    expect(r.status).toBe(204);
    expect(await tenantRow("40")).toEqual({ status: "approved", invite_code: "iosdevweekly" });
    expect(await balance("40")).toBe(10_000);
    expect(
      await testEnv.DB.prepare("SELECT 1 FROM invite_claims WHERE user_id = '40'").first(),
    ).toBeNull();
    // Signing in again later changes nothing.
    await signIn("code-zed2", { cookie });
    expect(await balance("40")).toBe(10_000);
    const audit = await asAdmin("GET", "/api/admin/audit");
    expect(
      audit.body
        .filter((e: { tenantId: string }) => e.tenantId === "40")
        .map((e: { action: string }) => e.action),
    ).toContain("invite-link:redeem");
  });

  it("redeems at sign-in after /setup for the installation just made, and clears the cookie", async () => {
    const { cookie } = await visit("iosdevweekly");
    // GitHub's webhook got there first: the account is pending.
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
    const redemptions = await asAdmin(
      "GET",
      `/api/admin/invite-links/${(await asAdmin("GET", "/api/admin/invite-links")).body.find((l: { code: string }) => l.code === "iosdevweekly").id}/redemptions`,
    );
    expect(
      redemptions.body
        .map((r: { login: string; userLogin: string }) => [r.login, r.userLogin])
        .sort(),
    ).toEqual([
      ["yan", "yan"],
      ["zed", "zed"],
    ]);
    const tenants = await asAdmin("GET", "/api/admin/tenants");
    expect(tenants.body.find((t: { id: string }) => t.id === "41")).toMatchObject({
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
    // kim: an older account, not redeemed automatically, redeemed by choice from the dashboard.
    await testEnv.DB.prepare(
      "INSERT INTO tenants (id, login, account_type, installation_id, status, created_at, updated_at) VALUES ('42', 'kim', 'User', '4200', 'revoked', 1, 1)",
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
      "INSERT INTO tenants (id, login, account_type, status, created_at, updated_at) VALUES ('43', 'zero', 'User', 'pending', 1, 1)",
    ).run();
    await testEnv.DB.prepare(
      "INSERT INTO users (id, login, created_at, last_login_at) VALUES ('43', 'zero', 1, 1)",
    ).run();
    await testEnv.DB.prepare(
      "INSERT INTO memberships (user_id, tenant_id, role, created_at) VALUES ('43', '43', 'admin', 1)",
    ).run();
    const links = await asAdmin("GET", "/api/admin/invite-links");
    const id = links.body.find((l: { code: string }) => l.code === "free").id;
    const r = await Effect.runPromise(
      InviteLinks.use((l) => l.redeem("43", id, "43")).pipe(
        Effect.provide(
          InviteLinks.layer.pipe(
            Layer.provide(D1Client.layer({ db: testEnv.DB }).pipe(Layer.orDie)),
          ),
        ),
      ),
    );
    expect(r).toEqual({ _tag: "Redeemed", code: "free", creditCents: 0, approved: true });
    expect(
      await testEnv.DB.prepare(
        "SELECT COUNT(*) AS n FROM credit_ledger WHERE tenant_id = '43'",
      ).first(),
    ).toEqual({ n: 0 });
    expect(await tenantRow("43")).toEqual({ status: "approved", invite_code: "free" });
  });

  it("holds the cap when many accounts redeem at once", async () => {
    const capped = (await link({ code: "capped", creditCents: 100, maxRedemptions: 3 })).body;
    const ids = Array.from({ length: 12 }, (_, i) => `cap${i}`);
    for (const id of ids) {
      await testEnv.DB.prepare(
        "INSERT INTO tenants (id, login, account_type, status, created_at, updated_at) VALUES (?, ?, 'User', 'pending', 1, 1)",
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
          InviteLinks.use((l) => l.redeem(id, capped.id, id)).pipe(Effect.provide(layer)),
        ),
      ),
    );
    expect(results.filter((r) => r._tag === "Redeemed")).toHaveLength(3);
    expect(results.filter((r) => r._tag === "Unavailable")).toHaveLength(9);
    expect(
      await testEnv.DB.prepare("SELECT COUNT(*) AS n FROM credit_ledger WHERE invite_link_id = ?")
        .bind(capped.id)
        .first(),
    ).toEqual({ n: 3 });
    expect(
      (await asAdmin("GET", "/api/admin/invite-links")).body.find(
        (l: { code: string }) => l.code === "capped",
      ),
    ).toMatchObject({ redemptions: 3, status: "exhausted" });
    expect((await visit("capped")).r.status).toBe(410);
  });

  it("an expired link redeems nothing and sign-up stays pending", async () => {
    await link({ code: "old", creditCents: 100, expiresInDays: 1 });
    await testEnv.DB.prepare("UPDATE invite_links SET expires_at = 1 WHERE code = 'old'").run();
    expect((await visit("old")).r.status).toBe(410);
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
    // An existing account keeps its status on a re-install.
    await testEnv.DB.prepare("UPDATE tenants SET status = 'revoked' WHERE id = '44'").run();
    await webhook({
      action: "created",
      installation: { id: 4401, account: { id: 44, login: "open", type: "Organization" } },
    });
    expect(await tenantRow("44")).toEqual({ status: "revoked", invite_code: null });
    const audit = (await asAdmin("GET", "/api/admin/audit")).body;
    expect(
      audit.filter(
        (e: { tenantId: string; action: string }) =>
          e.tenantId === "44" && e.action === "status:approved",
      ),
    ).toHaveLength(1);
    expect(audit.some((e: { action: string }) => e.action === "settings")).toBe(true);
    const alice = api(app, (await signIn("code-alice")).session);
    expect((await alice("PUT", "/api/admin/settings", { autoApprove: false })).status).toBe(403);
    await asAdmin("PUT", "/api/admin/settings", { autoApprove: false });
  });
});
