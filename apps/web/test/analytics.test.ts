import { beforeAll, describe, expect, it } from "vitest";
import { makeApp } from "../src/App.ts";
import { GrowthSource } from "../src/Growth.ts";
import { accounts, api, BASE, codes, fakeGitHub, signIn, signWebhook, testEnv } from "./helpers.ts";

const DAY = 86_400_000;
const points: Array<{ blobs: Array<string>; indexes: Array<string> }> = [];
const EVENTS = {
  writeDataPoint: (p: { blobs: Array<string>; indexes: Array<string> }) => void points.push(p),
} as unknown as AnalyticsEngineDataset;
const named = (name: string) => points.filter((p) => p.blobs[0] === name);
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

const now = Date.now();
const app = makeApp(
  { ...testEnv, EVENTS },
  {
    github: fakeGitHub(accounts, codes),
    growth: GrowthSource.fixed({
      counts: [
        { name: "page_view", detail: "", n: 120 },
        { name: "install_script", detail: "", n: 30 },
        { name: "sign_in", detail: "returning", n: 4 },
      ],
      daily: [{ day: day(now), name: "page_view", n: 20 }],
      referrers: [{ host: "news.ycombinator.com", n: 50 }],
      campaigns: [{ source: "newsletter", medium: "email", campaign: "launch", n: 10 }],
      inviteVisits: [{ code: "growth-test", n: 7 }],
      // Tenant g1: first hit 30 days ago, active in its second and fourth week. g2: never again.
      activity: [
        { tenant: "g1", day: day(now - 20 * DAY), n: 3 },
        { tenant: "g1", day: day(now - 5 * DAY), n: 3 },
        { tenant: "g2", day: day(now), n: 1 },
      ],
      warm: [{ repos: 3 }],
    }),
  },
);

beforeAll(async () => {
  points.length = 0;
});

describe("events", () => {
  it("counts landing and docs page loads with referrer, campaign and device, and the install script", async () => {
    await app.fetch(
      new Request(`${BASE}/?utm_source=Newsletter&utm_campaign=launch`, {
        headers: {
          accept: "text/html",
          referer: "https://www.news.ycombinator.com/item?id=1",
          "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Mobile",
        },
      }),
    );
    await app.fetch(
      new Request(`${BASE}/docs/`, {
        headers: {
          accept: "text/html",
          referer: `${BASE}/`,
          "user-agent": "Mozilla/5.0 (Macintosh)",
        },
      }),
    );
    await app.fetch(new Request(`${BASE}/docs/app.js`, { headers: { accept: "*/*" } }));
    await app.fetch(new Request(`${BASE}/install.sh`, { headers: { "user-agent": "curl/8.7.1" } }));
    const views = named("page_view");
    expect(views).toHaveLength(2);
    expect(views[0]!.blobs.slice(0, 8)).toEqual([
      "page_view",
      "/",
      "news.ycombinator.com",
      "newsletter",
      "",
      "launch",
      "",
      "mobile",
    ]);
    // A link from our own pages is no referrer.
    expect(views[1]!.blobs.slice(1, 3)).toEqual(["/docs/", ""]);
    expect(views[1]!.blobs[7]).toBe("desktop");
    expect(named("install_script")[0]!.blobs[7]).toBe("cli");
    // Nothing that identifies a visitor.
    expect(JSON.stringify(views)).not.toMatch(/\d+\.\d+\.\d+\.\d+|cookie/);
  });

  it("takes whitelisted beacon events only", async () => {
    const post = (body: string) =>
      app.fetch(
        new Request(`${BASE}/api/e`, {
          method: "POST",
          body,
          headers: { referer: `${BASE}/docs/install` },
        }),
      );
    expect((await post(JSON.stringify({ name: "install_copy" }))).status).toBe(204);
    expect((await post(JSON.stringify({ name: "sign_in" }))).status).toBe(400);
    expect((await post("nonsense")).status).toBe(400);
    expect((await app.fetch(new Request(`${BASE}/api/e`))).status).toBe(405);
    expect(named("install_copy").map((p) => p.blobs[1])).toEqual(["/docs/install"]);
    expect(named("sign_in")).toHaveLength(0);
  });

  it("tells new sign-ins from returning ones, and records installs and approvals", async () => {
    await signIn(app, "code-eve");
    await signIn(app, "code-eve");
    expect(named("sign_in").map((p) => p.blobs[10])).toEqual(["new", "returning"]);
    const body = JSON.stringify({
      action: "created",
      installation: { id: 950, account: { id: 950, login: "growco", type: "Organization" } },
    });
    await app.fetch(
      new Request(`${BASE}/github/webhook`, {
        method: "POST",
        headers: {
          "x-github-event": "installation",
          "x-hub-signature-256": await signWebhook("test-webhook-secret", body),
        },
        body,
      }),
    );
    expect(named("app_install").map((p) => p.blobs[9])).toEqual(["950"]);
    const admin = api(app, await signIn(app, "code-admin"));
    await admin("POST", "/api/admin/tenants/950/status", { status: "approved" });
    await admin("POST", "/api/admin/tenants/950/status", { status: "revoked" });
    await admin("POST", "/api/admin/tenants/950/status", { status: "approved" });
    // The milestone and its event happen once.
    expect(named("tenant_approved").map((p) => [p.blobs[9], p.blobs[10]])).toEqual([
      ["950", "admin"],
    ]);
    expect(
      await testEnv.DB.prepare(
        "SELECT COUNT(*) AS n FROM tenant_milestones WHERE tenant_id = '950'",
      ).first(),
    ).toEqual({ n: 1 });
  });
});

describe("growth page", () => {
  it("combines Analytics Engine and D1 into the funnel, sources, invite links and retention", async () => {
    const admin = api(app, await signIn(app, "code-admin"));
    await admin("POST", "/api/admin/invite-links", {
      code: "growth-test",
      label: "test",
      creditCents: 0,
      maxRedemptions: 30,
      expiresInDays: null,
    });
    await testEnv.DB.prepare(
      "INSERT INTO tenant_milestones (tenant_id, name, at) VALUES ('g1', 'first_hit', ?), ('g2', 'first_hit', ?), ('g1', 'first_ci_session', ?)",
    )
      .bind(now - 30 * DAY, now - 2 * DAY, now - 31 * DAY)
      .run();
    const r = await admin("GET", "/api/admin/growth?days=30");
    expect(r.status).toBe(200);
    const g = r.body;
    expect(g.eventsAvailable).toBe(true);
    expect(g.funnel).toMatchObject({ visits: 120, installScripts: 30, approved: 1, activated: 1 });
    // D1: users and tenants created in the period (this file's sign-ins and installs).
    expect(g.funnel.signIns).toBeGreaterThanOrEqual(2);
    expect(g.funnel.installs).toBeGreaterThanOrEqual(1);
    expect(g.events["sign_in:returning"]).toBe(4);
    expect(g.daily).toHaveLength(30);
    expect(g.daily.at(-1)).toMatchObject({ day: day(now), visits: 20 });
    expect(g.referrers).toEqual([{ host: "news.ycombinator.com", visits: 50 }]);
    expect(g.campaigns).toEqual([
      { source: "newsletter", medium: "email", campaign: "launch", visits: 10 },
    ]);
    expect(g.invites.find((i: { code: string }) => i.code === "growth-test")).toMatchObject({
      visits: 7,
      redemptions: 0,
      maxRedemptions: 30,
      status: "active",
    });
    expect(g.weeklyActive).toHaveLength(12);
    expect(g.weeklyActive.at(-1).tenants).toBeGreaterThanOrEqual(1);
    expect(g.retention).toEqual({
      week2: { cohort: 1, retained: 1 },
      week4: { cohort: 1, retained: 1 },
    });
    expect(g.warmRepositories).toBe(3);
    expect((await admin("GET", "/api/admin/growth?days=7")).body.daily).toHaveLength(7);
    expect((await admin("GET", "/api/admin/growth?days=12")).status).toBe(400);
    expect(
      (await api(app, await signIn(app, "code-alice"))("GET", "/api/admin/growth")).status,
    ).toBe(403);
  });
});
