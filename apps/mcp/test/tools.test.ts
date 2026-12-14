import { beforeAll, describe, expect, it } from "vitest";
import { MCP_PATH } from "../src/server.ts";
import { history, stored } from "./fixtures.ts";
import { bob, eve, handleMcp, readRpc, seed } from "./helpers.ts";
import { session } from "./mcp-session.ts";

let ids: Array<number> = [];
beforeAll(async () => {
  ids = await seed([...history(), stored(6, {}, "acme/web")]);
});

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
  it("ci_checkup: reads GitHub, outside Warmbuild, turns a bad name into an error", async () => {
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
    const filters = { jobId: 999, branch: "release", pr: 7 };
    expect(await s.call("latest_ci_report", { repository: "Acme/App", ...filters })).toMatchObject({
      isError: true,
      text: "no CI report for job 999, branch release, PR #7 in Acme/App's last 5 jobs",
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

  it("answers GET with 405: there is no server-sent stream", async () => {
    expect(
      (
        await handleMcp(
          new Request(`https://mcp.test${MCP_PATH}`, { headers: { accept: "text/event-stream" } }),
          bob,
        )
      ).status,
    ).toBe(405);
  });
});
