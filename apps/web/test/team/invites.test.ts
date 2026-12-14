import { sha256Hex } from "@warmbuild/backend/crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { type api, testEnv } from "../helpers.ts";
import { cli, signInMonaTeam, subjects, tokenRow } from "./mona-account.ts";

let mona: ReturnType<typeof api>;
let erin: ReturnType<typeof api>;
let carlWeb: ReturnType<typeof api>;

beforeAll(async () => {
  ({ mona, erin, carlWeb } = await signInMonaTeam());
});

describe("invite links", () => {
  let url: string;
  let inviteId: string;

  it("lets an admin create one for a repository of the account, and nobody else", async () => {
    expect(
      (
        await mona("POST", "/api/tenants/700/invites", {
          repository: "other/app",
          note: "",
          expiresInDays: 7,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await carlWeb("POST", "/api/tenants/700/invites", {
          repository: "mona/app",
          note: "",
          expiresInDays: 7,
        })
      ).status,
    ).toBe(404);
    const response = await mona("POST", "/api/tenants/700/invites", {
      repository: "mona/App",
      note: "Contractor Erin",
      expiresInDays: 7,
    });
    expect(response.status).toBe(200);
    expect(response.body.url).toMatch(/^https:\/\/web\.test\/app\/#\/invite\/wbi_/);
    expect(response.body.invite).toEqual(
      expect.objectContaining({
        repository: "mona/app",
        note: "Contractor Erin",
        createdBy: "mona",
        uses: 0,
        revoked: false,
      }),
    );
    url = response.body.url;
    inviteId = response.body.invite.id;
    const stored = await testEnv.DB.prepare("SELECT hash FROM invites WHERE id = ?")
      .bind(inviteId)
      .first<{ hash: string }>();
    expect(stored!.hash).not.toContain("wbi_");
  });

  it("gives whoever signs in with it read access until it expires", async () => {
    const code = url.split("#/invite/")[1]!;
    const redeemed = await erin("POST", "/api/invites/redeem", { code });
    expect(redeemed.status).toBe(200);
    expect(redeemed.body).toEqual({
      tenant: "mona",
      repository: "mona/app",
      expiresAt: expect.any(Number),
      webUrl: "https://web.test",
    });
    await erin("POST", "/api/invites/redeem", { code });
    expect((await mona("GET", "/api/tenants/700/invites")).body[0].uses).toBe(1);
    const response = await cli({ githubToken: "gho_erin" });
    expect(response.status).toBe(200);
    expect(response.body.repositories).toEqual(["mona/app"]);
    expect(response.body.expiresAt).toBeLessThanOrEqual(redeemed.body.expiresAt);
    expect(response.body.expiresAt).toBeGreaterThan(Date.now() + 6 * 86_400_000);
  });

  it("refuses a wrong code", async () => {
    expect((await erin("POST", "/api/invites/redeem", { code: "wbi_nope" })).status).toBe(404);
  });

  it("ends the access granted through it when revoked", async () => {
    const response = await cli({ githubToken: "gho_erin" });
    expect((await mona("DELETE", `/api/tenants/700/invites/${inviteId}`)).status).toBe(204);
    expect((await tokenRow(response.body.token))!.revoked_at).not.toBeNull();
    expect((await cli({ githubToken: "gho_erin" })).status).toBe(403);
    expect(
      (await erin("POST", "/api/invites/redeem", { code: url.split("#/invite/")[1] })).status,
    ).toBe(404);
  });
});

describe("team page", () => {
  it("lists members and collaborators with builds; an admin revokes and restores", async () => {
    const carl = await cli({ githubToken: "gho_carl", repositories: ["mona/app"] });
    const id = (await testEnv.DB.prepare("SELECT id FROM api_tokens WHERE hash = ?")
      .bind(await sha256Hex(carl.body.token))
      .first<{ id: string }>())!.id;
    subjects.push({
      subject: `token:${id}`,
      builds: 3,
      hits: 90,
      misses: 10,
      lastAt: Date.now() - 60_000,
    });
    const team = await mona("GET", "/api/tenants/700/team");
    expect(team.status).toBe(200);
    expect(team.body.statsAvailable).toBe(true);
    const byLogin = Object.fromEntries(
      team.body.developers.map((d: { login: string }) => [d.login, d]),
    );
    expect(byLogin.carl).toEqual(
      expect.objectContaining({
        access: "github",
        repositories: ["mona/app"],
        builds: 3,
        hits: 90,
        misses: 10,
        revoked: false,
        accessUntil: null,
      }),
    );
    expect(byLogin.mona).toEqual(expect.objectContaining({ access: "admin", revoked: false }));
    // Her revoked token was never used: nothing to show.
    expect(byLogin.erin).toBeUndefined();
    expect(team.body.developers[0].login).toBe("carl");

    expect((await mona("POST", "/api/tenants/700/team/700/revoke")).status).toBe(403);
    expect((await mona("POST", "/api/tenants/700/team/701/revoke")).status).toBe(204);
    expect((await tokenRow(carl.body.token))!.revoked_at).not.toBeNull();
    expect((await cli({ githubToken: "gho_carl", repositories: ["mona/app"] })).status).toBe(403);
    expect(
      (await mona("GET", "/api/tenants/700/team")).body.developers.find(
        (d: { login: string }) => d.login === "carl",
      ).revoked,
    ).toBe(true);
    expect((await mona("POST", "/api/tenants/700/team/701/restore")).status).toBe(204);
    expect((await cli({ githubToken: "gho_carl", repositories: ["mona/app"] })).status).toBe(200);
  });
});
