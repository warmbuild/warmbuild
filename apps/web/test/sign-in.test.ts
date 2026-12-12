import { exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { safeNext } from "../src/routes.ts";
import { type DashboardUsers, signInDashboardUsers } from "./dashboard-users.ts";
import { api, BASE, makeTestApp, type App } from "./helpers.ts";

let app: App;
let as: DashboardUsers;

beforeAll(async () => {
  app = makeTestApp();
  as = await signInDashboardUsers(app);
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
