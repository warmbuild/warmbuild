import { beforeAll, describe, expect, it } from "vitest";
import { history, stored } from "./fixtures.ts";
import { admin, eve, readRpc, seed, testEnv } from "./helpers.ts";
import { session } from "./mcp-session.ts";

beforeAll(async () => {
  await seed([...history(), stored(6, {}, "acme/web")]);
});

describe("access", () => {
  it("refuses other accounts' repositories and bad input", async () => {
    const e = await session(eve);
    const denied = await e.call("build_insights", { repository: "acme/app" });
    expect(denied.isError).toBe(true);
    expect(denied.text).toMatch(/eve has no Warmbuild access to acme/);
    expect((await e.call("latest_ci_report", { repository: "evil/app" })).text).toMatch(
      /no Warmbuild CI reports yet/,
    );
    expect((await e.call("tests", { repository: "not a repo", kind: "slow" })).text).toMatch(
      /not owner\/name/,
    );
    const bad = await e.rpc("tools/call", {
      name: "tests",
      arguments: { repository: "acme/app", kind: "fast" },
    });
    expect((await readRpc(bad)).error?.code).toBe(-32602);
  });

  it("lets team access read its repositories only, while live and not revoked", async () => {
    const db = testEnv.DB;
    const now = Date.now();
    await db
      .prepare(
        "INSERT INTO repo_access " +
          "(tenant_id, user_id, repository, source, created_at, checked_at) " +
          "VALUES ('500', '12', 'acme/app', 'github', ?, ?)",
      )
      .bind(now, now)
      .run();
    const e = await session(eve);
    expect(
      (await e.call("list_repositories")).data.repositories.map(
        (r: { repository: string }) => r.repository,
      ),
    ).toEqual(["acme/app"]);
    expect((await e.call("build_insights", { repository: "Acme/App" })).isError).toBe(false);
    expect((await e.call("build_insights", { repository: "acme/web" })).text).toBe(
      "eve has Warmbuild access to acme/app on acme, not acme/web",
    );
    await db
      .prepare(
        "INSERT INTO access_blocks (tenant_id, user_id, blocked_by, blocked_at) " +
          "VALUES ('500', '12', '11', ?)",
      )
      .bind(now)
      .run();
    expect((await e.call("build_insights", { repository: "acme/app" })).isError).toBe(true);
    await db.batch([
      db.prepare("DELETE FROM access_blocks"),
      db.prepare("DELETE FROM repo_access"),
    ]);
  });

  it("lets the site admin read any account, as on the dashboard", async () => {
    expect(
      (await (await session(admin)).call("build_insights", { repository: "acme/app" })).isError,
    ).toBe(false);
  });

  it("checks the site admin's own access for an account Warmbuild does not know", async () => {
    const denied = await (
      await session(admin)
    ).call("build_insights", {
      repository: "nobody/app",
    });
    expect(denied.text).toBe(
      "boss has no Warmbuild access to nobody: install the Warmbuild GitHub App there, ask an " +
        "admin of the account for an invite, or sign in to the dashboard again to refresh " +
        "memberships",
    );
  });

  it("lets a wildcard grant read every repository of the account", async () => {
    const db = testEnv.DB;
    const now = Date.now();
    await db
      .prepare(
        "INSERT INTO repo_access " +
          "(tenant_id, user_id, repository, source, created_at, checked_at) " +
          "VALUES ('500', '12', 'acme/app', 'github', ?, ?), ('500', '12', '*', 'github', ?, ?)",
      )
      .bind(now, now, now, now)
      .run();
    const e = await session(eve);
    const listed = (await e.call("list_repositories")).data.repositories;
    expect(listed.map((r: { repository: string }) => r.repository)).toEqual([
      "acme/web",
      "acme/app",
    ]);
    expect((await e.call("build_insights", { repository: "acme/web" })).isError).toBe(false);
    await db.prepare("DELETE FROM repo_access").run();
  });
});
