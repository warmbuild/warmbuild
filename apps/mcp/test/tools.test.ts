import { beforeAll, describe, expect, it } from "vitest";
import type { McpUser } from "../src/env.ts";
import { makeMcp, MCP_PATH } from "../src/server.ts";
import { history, stored } from "./fixtures.ts";
import { admin, bob, eve, MCP_URL, readRpc, rpcHeaders, seed, testEnv } from "./helpers.ts";

let ids: Array<number> = [];
beforeAll(async () => {
  ids = await seed([...history(), stored(6, {}, "acme/web")]);
});

// A 2025-06-18 session, as Claude and Cursor open one: initialize, then calls with the session id.
// Every call goes to a new server, as a request may land on another Worker isolate.
const session = async (user: McpUser) => {
  const init = await makeMcp(testEnv).handle(
    new Request(MCP_URL, {
      method: "POST",
      headers: rpcHeaders(),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 0,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "test", version: "1" },
        },
      }),
    }),
    user,
  );
  expect(init.status).toBe(200);
  const body = await readRpc(init);
  expect(body.result.protocolVersion).toBe("2025-06-18");
  const sessionId = init.headers.get("mcp-session-id")!;
  expect(sessionId).toBeTruthy();
  let id = 1;
  const rpc = (method: string, params?: unknown, as: McpUser = user, sid = sessionId) =>
    makeMcp(testEnv).handle(
      new Request(MCP_URL, {
        method: "POST",
        headers: rpcHeaders({ "mcp-session-id": sid, "mcp-protocol-version": "2025-06-18" }),
        body: JSON.stringify({ jsonrpc: "2.0", id: id++, method, params }),
      }),
      as,
    );
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const response = await rpc("tools/call", { name, arguments: args });
    expect(response.status).toBe(200);
    const result = (await readRpc(response)).result;
    return {
      isError: result.isError as boolean,
      data: result.structuredContent as any,
      text: result.content[0]?.text as string,
    };
  };
  return { sessionId, rpc, call, info: body.result };
};

describe("the MCP endpoint", () => {
  it("lists seven read-only tools", async () => {
    const s = await session(bob);
    expect(s.info.serverInfo.name).toBe("warmbuild");
    const list = (await readRpc(await s.rpc("tools/list"))).result.tools as Array<{
      name: string;
      annotations: Record<string, boolean>;
    }>;
    expect(list.map((t) => t.name).sort()).toEqual([
      "build_insights",
      "ci_checkup",
      "latest_ci_report",
      "list_repositories",
      "pr_test_selection",
      "tests",
      "why_cache_miss",
    ]);
    for (const t of list)
      expect(t.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
  });

  it("keeps a session across servers, but not for another user or a forged id", async () => {
    const s = await session(bob);
    expect((await s.rpc("tools/list", undefined, eve)).status).toBe(404);
    expect(
      (await s.rpc("tools/list", undefined, bob, s.sessionId.slice(0, -2) + "xx")).status,
    ).toBe(404);
  });
});

describe("tools", () => {
  it("ci_checkup: reads GitHub, outside Warmbuild, and turns a bad name into a tool error", async () => {
    const s = await session(bob);
    const list = (await readRpc(await s.rpc("tools/list"))).result.tools as Array<{
      name: string;
      annotations: Record<string, boolean>;
    }>;
    expect(list.find((t) => t.name === "ci_checkup")?.annotations).toMatchObject({
      readOnlyHint: true,
      openWorldHint: true,
    });
    const result = await s.call("ci_checkup", { repository: "not a repository" });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("not owner/name");
  });

  it("list_repositories: the user's accounts only", async () => {
    const bobs = await (await session(bob)).call("list_repositories");
    expect(bobs.data.repositories.map((r: { repository: string }) => r.repository)).toEqual([
      "acme/web",
      "acme/app",
    ]);
    expect(bobs.data.repositories[1]).toMatchObject({ account: "acme", reports: 5 });
    expect((await (await session(eve)).call("list_repositories")).data.repositories).toEqual([]);
  });

  it("latest_ci_report: newest, per PR, per job id", async () => {
    const s = await session(bob);
    expect((await s.call("latest_ci_report", { repository: "acme/app" })).data).toMatchObject({
      xcode: "26.3",
      cache: { misses: 30 },
    });
    expect(
      (await s.call("latest_ci_report", { repository: "acme/app", pr: 42 })).data,
    ).toMatchObject({ pr: 42, selection: { selected: 2, total: 40 } });
    const byId = await s.call("latest_ci_report", { repository: "acme/app", jobId: ids[5] });
    expect(byId.data.sha).toBe("0001abcdef01");
    const none = await s.call("latest_ci_report", { repository: "acme/app", branch: "release" });
    expect(none).toMatchObject({
      isError: true,
      text: "no CI report for branch release in acme/app's last 5 jobs",
    });
  });

  it("why_cache_miss, tests, pr_test_selection, build_insights", async () => {
    const s = await session(bob);
    expect((await s.call("why_cache_miss", { repository: "acme/app" })).data).toMatchObject({
      target: "App",
      changed: expect.arrayContaining([{ field: "xcode", from: "26.2", to: "26.3" }]),
    });
    expect(
      (await s.call("tests", { repository: "acme/app", kind: "flaky" })).data.tests[0],
    ).toMatchObject({ id: "AppTests/Net/testRetry()", flakyJobs: 2 });
    expect(
      (await s.call("pr_test_selection", { repository: "acme/app", pr: 42 })).data.missedFailures,
    ).toHaveLength(1);
    expect((await s.call("pr_test_selection", { repository: "acme/app", pr: 1 })).isError).toBe(
      true,
    );
    expect((await s.call("build_insights", { repository: "acme/app" })).data).toMatchObject({
      jobs: 5,
    });
  });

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
        "INSERT INTO repo_access (tenant_id, user_id, repository, source, created_at, checked_at) VALUES ('500', '12', 'acme/app', 'github', ?, ?)",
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
        "INSERT INTO access_blocks (tenant_id, user_id, blocked_by, blocked_at) VALUES ('500', '12', '11', ?)",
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

  it("answers GET with 405: there is no server-sent stream", async () => {
    expect(
      (
        await makeMcp(testEnv).handle(
          new Request(`https://mcp.test${MCP_PATH}`, { headers: { accept: "text/event-stream" } }),
          bob,
        )
      ).status,
    ).toBe(405);
  });
});
