import { beforeAll, describe, expect, it } from "vitest";
import { type api, testEnv } from "../helpers.ts";
import { app, cli, github, signInMonaTeam, tokenRow } from "./mona-account.ts";

let mona: ReturnType<typeof api>;
let carlWeb: ReturnType<typeof api>;

beforeAll(async () => {
  ({ mona, carlWeb } = await signInMonaTeam());
});

describe("access through GitHub", () => {
  it(
    "makes only the owner a member of a personal account, " +
      "not the collaborators GitHub also lists it to",
    async () => {
      expect((await mona("GET", "/api/me")).body.tenants).toEqual([
        expect.objectContaining({ login: "mona", role: "admin" }),
      ]);
      expect((await carlWeb("GET", "/api/me")).body.tenants).toEqual([]);
      expect((await carlWeb("GET", "/api/tenants/700/team")).status).toBe(404);
    },
  );

  it("gives a collaborator a read-only token for the repositories their Mac builds", async () => {
    const response = await cli({
      githubToken: "gho_carl",
      repositories: ["mona/App", "mona/public", "someone/else", "not a repo"],
    });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      token: expect.stringMatching(/^wbt_/),
      tenant: "mona",
      expiresAt: expect.any(Number),
      repositories: ["mona/app"],
    });
    expect(await tokenRow(response.body.token)).toEqual(
      expect.objectContaining({
        tenant_id: "700",
        can_write: 0,
        scope: "repositories",
        revoked_at: null,
      }),
    );
  });

  it("refuses write for a collaborator", async () => {
    const response = await cli({
      githubToken: "gho_carl",
      repositories: ["mona/app"],
      write: true,
    });
    expect(response.status).toBe(403);
  });

  it("does not let everyone in through a public repository", async () => {
    const response = await cli({ githubToken: "gho_dave", repositories: ["mona/public"] });
    expect(response.status).toBe(403);
    expect(response.body.message).toContain("Ask an admin of the account for an invite link");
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
    const response = await cli({ githubToken: "gho_carl", repositories: ["mona/app"] });
    await testEnv.DB.prepare("UPDATE repo_access SET checked_at = ? WHERE user_id = '701'")
      .bind(Date.now() - 25 * 3_600_000)
      .run();
    await app.sweep();
    const kept = await testEnv.DB.prepare(
      "SELECT checked_at, revoked_at FROM repo_access " +
        "WHERE user_id = '701' AND repository = 'mona/app'",
    ).first<{ checked_at: number; revoked_at: number | null }>();
    expect(kept!.revoked_at).toBeNull();
    expect(kept!.checked_at).toBeGreaterThan(Date.now() - 60_000);
    github.collaborators.delete("mona/app:carl");
    await testEnv.DB.prepare("UPDATE repo_access SET checked_at = ? WHERE user_id = '701'")
      .bind(Date.now() - 25 * 3_600_000)
      .run();
    await app.sweep();
    expect((await tokenRow(response.body.token))!.revoked_at).not.toBeNull();
    expect((await cli({ githubToken: "gho_carl", repositories: ["mona/app"] })).status).toBe(403);
    github.collaborators.add("mona/app:carl");
  });
});
