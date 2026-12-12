import { sha256Hex } from "@warmbuild/backend/crypto";
import { Effect, Layer } from "effect";
import { beforeAll, describe, expect, it } from "vitest";
import { makeApp } from "../src/app.ts";
import { GitHubApp, GitHubError, type GitHubInstallation } from "../src/github.ts";
import { type SubjectStats, UsageStats } from "../src/usage-stats.ts";
import { api, fakeGitHub, signIn, testEnv, type FakeAccount } from "./helpers.ts";

// A personal account (mona) with one private and one public repository. GitHub lists mona's
// installation to her collaborators too, as it does for real.
const monaInstall: GitHubInstallation = {
  id: "inst-700",
  account: { id: "700", login: "mona", type: "User" },
};
const account = (
  id: string,
  login: string,
  installations: ReadonlyArray<GitHubInstallation> = [],
): FakeAccount => ({
  user: { id, login, name: null, avatarUrl: null },
  installations,
});
const accounts = {
  gho_mona: account("700", "mona", [monaInstall]),
  gho_carl: account("701", "carl", [monaInstall]),
  gho_dave: account("702", "dave"),
  gho_erin: account("703", "erin"),
};
const codes = { "code-mona": "gho_mona", "code-erin": "gho_erin", "code-carl": "gho_carl" };

// GitHub as the App sees it through mona's installation.
const github = {
  repos: new Map([
    ["mona/app", { fullName: "mona/App", ownerId: "700", private: true, defaultBranch: "main" }],
    [
      "mona/public",
      { fullName: "mona/public", ownerId: "700", private: false, defaultBranch: "main" },
    ],
  ]),
  collaborators: new Set(["mona/app:carl", "mona/app:mona"]),
  logins: new Map([
    ["700", "mona"],
    ["701", "carl"],
    ["702", "dave"],
    ["703", "erin"],
  ]),
  down: false,
};
const fakeApp = Layer.succeed(GitHubApp, {
  repository: (installationId, repository) =>
    github.down
      ? Effect.fail(new GitHubError({ message: "503" }))
      : Effect.succeed(
          installationId === "inst-700" ? github.repos.get(repository.toLowerCase()) : undefined,
        ),
  isCollaborator: (_installationId, repository, login) =>
    github.down
      ? Effect.fail(new GitHubError({ message: "503" }))
      : Effect.succeed(github.collaborators.has(`${repository.toLowerCase()}:${login}`)),
  loginOf: (_installationId, userId) =>
    github.down
      ? Effect.fail(new GitHubError({ message: "503" }))
      : Effect.succeed(github.logins.get(userId)),
  repositories: () => Effect.succeed([...github.repos.values()]),
  workflowFiles: () => Effect.succeed([]),
  permissions: () => Effect.succeed({}),
  actionsWorkflows: () => Effect.succeed(undefined),
  dispatchWorkflow: () => Effect.succeed("refused"),
  openPullRequest: () => Effect.fail(new GitHubError({ message: "not in this test" })),
});
const subjects: Array<SubjectStats> = [];
const stats = Layer.succeed(UsageStats, {
  forTenant: () => Effect.succeed({ available: true, days: [], timeSavedMs: 0 }),
  bySubject: () => Effect.succeed(subjects),
});

const app = makeApp(testEnv, { github: fakeGitHub(accounts, codes), githubApp: fakeApp, stats });
const cli = (body: Record<string, unknown>) =>
  api(app, undefined)("POST", "/api/cli/login", body, false);
const tokenRow = async (token: string) =>
  testEnv.DB.prepare(
    "SELECT tenant_id, can_write, scope, expires_at, revoked_at FROM api_tokens WHERE hash = ?",
  )
    .bind(await sha256Hex(token))
    .first<{
      tenant_id: string;
      can_write: number;
      scope: string;
      expires_at: number;
      revoked_at: number | null;
    }>();

let mona: ReturnType<typeof api>;
let erin: ReturnType<typeof api>;
let carlWeb: ReturnType<typeof api>;

beforeAll(async () => {
  mona = api(app, await signIn(app, "code-mona"));
  erin = api(app, await signIn(app, "code-erin"));
  carlWeb = api(app, await signIn(app, "code-carl"));
  await testEnv.DB.prepare("UPDATE tenants SET status = 'approved' WHERE id = '700'").run();
});

describe("access through GitHub", () => {
  it("makes only the owner a member of a personal account, not the collaborators GitHub also lists it to", async () => {
    expect((await mona("GET", "/api/me")).body.tenants).toEqual([
      expect.objectContaining({ login: "mona", role: "admin" }),
    ]);
    expect((await carlWeb("GET", "/api/me")).body.tenants).toEqual([]);
    expect((await carlWeb("GET", "/api/tenants/700/team")).status).toBe(404);
  });

  it("gives a collaborator a read-only token for the repositories their Mac builds", async () => {
    const r = await cli({
      githubToken: "gho_carl",
      repositories: ["mona/App", "mona/public", "someone/else", "not a repo"],
    });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      token: expect.stringMatching(/^wbt_/),
      tenant: "mona",
      expiresAt: expect.any(Number),
      repositories: ["mona/app"],
    });
    expect(await tokenRow(r.body.token)).toEqual(
      expect.objectContaining({
        tenant_id: "700",
        can_write: 0,
        scope: "repositories",
        revoked_at: null,
      }),
    );
  });

  it("refuses write for a collaborator", async () => {
    const r = await cli({ githubToken: "gho_carl", repositories: ["mona/app"], write: true });
    expect(r.status).toBe(403);
  });

  it("does not let everyone in through a public repository", async () => {
    const r = await cli({ githubToken: "gho_dave", repositories: ["mona/public"] });
    expect(r.status).toBe(403);
    expect(r.body.message).toContain("Ask an admin of the account for an invite link");
  });

  it("grants nothing on an account that is not approved", async () => {
    await testEnv.DB.prepare("UPDATE tenants SET status = 'pending' WHERE id = '700'").run();
    try {
      expect((await cli({ githubToken: "gho_carl", repositories: ["mona/app"] })).status).toBe(403);
    } finally {
      await testEnv.DB.prepare("UPDATE tenants SET status = 'approved' WHERE id = '700'").run();
    }
  });

  it("keeps what was recorded while GitHub does not answer", async () => {
    github.down = true;
    try {
      expect((await cli({ githubToken: "gho_carl", repositories: ["mona/app"] })).status).toBe(200);
    } finally {
      github.down = false;
    }
  });

  it("closes the cache within a day of GitHub removing the collaborator", async () => {
    const r = await cli({ githubToken: "gho_carl", repositories: ["mona/app"] });
    // Checked a day ago and still a collaborator: kept.
    await testEnv.DB.prepare("UPDATE repo_access SET checked_at = ? WHERE user_id = '701'")
      .bind(Date.now() - 25 * 3_600_000)
      .run();
    await app.sweep();
    const kept = await testEnv.DB.prepare(
      "SELECT checked_at, revoked_at FROM repo_access WHERE user_id = '701' AND repository = 'mona/app'",
    ).first<{ checked_at: number; revoked_at: number | null }>();
    expect(kept!.revoked_at).toBeNull();
    expect(kept!.checked_at).toBeGreaterThan(Date.now() - 60_000);
    // Removed on GitHub: the next check after a day drops the access and revokes the token.
    github.collaborators.delete("mona/app:carl");
    await testEnv.DB.prepare("UPDATE repo_access SET checked_at = ? WHERE user_id = '701'")
      .bind(Date.now() - 25 * 3_600_000)
      .run();
    await app.sweep();
    expect((await tokenRow(r.body.token))!.revoked_at).not.toBeNull();
    expect((await cli({ githubToken: "gho_carl", repositories: ["mona/app"] })).status).toBe(403);
    github.collaborators.add("mona/app:carl");
  });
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
    const r = await mona("POST", "/api/tenants/700/invites", {
      repository: "mona/App",
      note: "Contractor Erin",
      expiresInDays: 7,
    });
    expect(r.status).toBe(200);
    expect(r.body.url).toMatch(/^https:\/\/web\.test\/app\/#\/invite\/wbi_/);
    expect(r.body.invite).toEqual(
      expect.objectContaining({
        repository: "mona/app",
        note: "Contractor Erin",
        createdBy: "mona",
        uses: 0,
        revoked: false,
      }),
    );
    url = r.body.url;
    inviteId = r.body.invite.id;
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
    // Taking it up twice counts once.
    await erin("POST", "/api/invites/redeem", { code });
    expect((await mona("GET", "/api/tenants/700/invites")).body[0].uses).toBe(1);
    const r = await cli({ githubToken: "gho_erin" });
    expect(r.status).toBe(200);
    expect(r.body.repositories).toEqual(["mona/app"]);
    expect(r.body.expiresAt).toBeLessThanOrEqual(redeemed.body.expiresAt);
    expect(r.body.expiresAt).toBeGreaterThan(Date.now() + 6 * 86_400_000);
  });

  it("refuses a wrong code", async () => {
    expect((await erin("POST", "/api/invites/redeem", { code: "wbi_nope" })).status).toBe(404);
  });

  it("ends the access granted through it when revoked", async () => {
    const r = await cli({ githubToken: "gho_erin" });
    expect((await mona("DELETE", `/api/tenants/700/invites/${inviteId}`)).status).toBe(204);
    expect((await tokenRow(r.body.token))!.revoked_at).not.toBeNull();
    expect((await cli({ githubToken: "gho_erin" })).status).toBe(403);
    expect(
      (await erin("POST", "/api/invites/redeem", { code: url.split("#/invite/")[1] })).status,
    ).toBe(404);
  });
});

describe("team page", () => {
  it("lists members and collaborators with their builds, and lets an admin revoke and restore", async () => {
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
    // GitHub still says yes, but the admin's revoke wins.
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
