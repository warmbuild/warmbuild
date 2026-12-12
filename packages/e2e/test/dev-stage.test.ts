// The built CLI and the MCP server against the deployed dev stage. Off by default: CI must not
// depend on a stage that may be mid-deploy. Run it after a dev deploy:
//
//   vp run --filter @warmbuild/cli build && pnpm --filter @warmbuild/e2e test:dev
//
// With WARMBUILD_DEV_TOKEN (a token from `warmbuild login` against https://dev.warmbuild.dev) and
// WARMBUILD_DEV_REPO (owner/name with CI reports in that account), it also runs every read
// command of the CLI on the stage's real reports.
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "cli/bin/dist/warmbuild.mjs");

const CACHE_URL = process.env.WARMBUILD_DEV_CACHE_URL ?? "https://cache-dev.warmbuild.dev";
const MCP_URL = process.env.WARMBUILD_DEV_MCP_URL ?? "https://mcp-dev.warmbuild.dev";
const enabled = process.env.WARMBUILD_DEV_E2E === "1";
const token = process.env.WARMBUILD_DEV_TOKEN;
const repository = process.env.WARMBUILD_DEV_REPO;

// The CLI with only what it needs, in a home of its own, so no login on this machine leaks in.
const warmbuild = (args: ReadonlyArray<string>, credential?: string) => {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "",
    HOME: mkdtempSync(join(tmpdir(), "wb-dev-")),
    WARMBUILD_URL: CACHE_URL,
  };
  if (credential) env.WARMBUILD_TOKEN = credential;
  return spawnSync(process.execPath, [cli, ...args], { env, encoding: "utf8" });
};

const json = (args: ReadonlyArray<string>) => {
  const result = warmbuild([...args, "--repo", repository!, "--json"], token);
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout);
};

describe.skipIf(!enabled)("the dev stage, signed out", () => {
  it("the cache API is up", async () => {
    const response = await fetch(`${CACHE_URL}/`);
    expect(await response.json()).toEqual({ service: "warmbuild-cache-api", status: "ok" });
  });

  it("the CLI names a bad token as the reason", () => {
    const builds = warmbuild(["builds", "--repo", "acme/app"], "wbt_not_a_token");
    expect(builds.status).toBe(1);
    expect(builds.stderr).toContain("unknown, revoked or expired API token");
  });

  it("the CLI without any credential says how to get one", () => {
    const builds = warmbuild(["builds", "--repo", "acme/app"]);
    expect(builds.status).toBe(1);
    expect(builds.stderr).toContain("warmbuild login");
  });

  it("the MCP endpoint sends a client to OAuth sign-in", async () => {
    const response = await fetch(`${MCP_URL}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(response.status).toBe(401);
    const challenge = response.headers.get("www-authenticate") ?? "";
    expect(challenge).toContain(
      `resource_metadata="${MCP_URL}/.well-known/oauth-protected-resource/mcp"`,
    );
  });

  it("the MCP server's OAuth metadata points at its own endpoints", async () => {
    const resource = await (
      await fetch(`${MCP_URL}/.well-known/oauth-protected-resource/mcp`)
    ).json();
    expect(resource).toMatchObject({ resource: `${MCP_URL}/mcp`, scopes_supported: ["read"] });
    const server = await (await fetch(`${MCP_URL}/.well-known/oauth-authorization-server`)).json();
    expect(server).toMatchObject({
      issuer: MCP_URL,
      authorization_endpoint: `${MCP_URL}/authorize`,
      token_endpoint: `${MCP_URL}/token`,
      registration_endpoint: `${MCP_URL}/register`,
    });
  });

  it("the MCP server's home page says how to add it", async () => {
    const page = await (await fetch(`${MCP_URL}/`)).text();
    expect(page).toContain(`${MCP_URL}/mcp`);
  });
});

describe.skipIf(!enabled || !token || !repository)("the dev stage, signed in", () => {
  it("builds, report and findings read the repository's reports", () => {
    const jobs = json(["builds", "--limit", "5"]);
    expect(jobs.length).toBeGreaterThan(0);
    const newest = json(["report"]);
    expect(newest.report.job.sha).toBe(jobs[0].sha);
    const again = json(["report", "--job", String(newest.id)]);
    expect(again.id).toBe(newest.id);
    expect(json(["findings"]).repository.toLowerCase()).toBe(repository!.toLowerCase());
  });

  it("why-miss compares the newest job's targets with earlier jobs", () => {
    const newest = json(["report"]);
    const target = newest.view.targets[0]?.name;
    expect(target, "the newest job has targets").toBeTruthy();
    const why = json(["why-miss", target]);
    expect(why.target).toBe(target);
  });

  it("insights and the slow, flaky and failing tests answer", () => {
    expect(json(["insights"])).toHaveProperty("repository");
    for (const kind of ["--slow", "--flaky", "--failing"]) {
      expect(Array.isArray(json(["tests", kind]))).toBe(true);
    }
  });
});
