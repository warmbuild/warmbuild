import type { Redacted } from "effect";
import { beforeAll, describe, expect, it } from "vitest";
import type { PullRequestDraft } from "../../src/github/github.ts";
import { appSession, generateAppKey, INSTALLATION, TOKEN_PATH } from "./app-session.ts";
import { pathOf, type Reply, type Sent } from "./fake-http.ts";

let privateKey: Redacted.Redacted;

beforeAll(async () => {
  privateKey = await generateAppKey();
});

const WORKFLOWS = "/repos/acme/app/contents/.github/workflows?ref=main";

const entry = (name: string, size = 100) => ({
  sha: `sha-${name}`,
  type: "file",
  name,
  path: `.github/workflows/${name}`,
  size,
});

const toGitHub = (sent: ReadonlyArray<Sent>) => sent.filter((s) => pathOf(s) !== TOKEN_PATH);

const readWorkflows = (route: (sent: Sent) => Reply) =>
  appSession(privateKey, route).run((app) => app.workflowFiles(INSTALLATION, "acme/app", "main"));

describe("GitHub App workflow files", () => {
  it("is none without contents permission, and empty without a workflows folder", async () => {
    expect(await readWorkflows(() => ({ status: 403 }))).toBeUndefined();
    expect(await readWorkflows(() => ({ status: 404 }))).toEqual([]);
  });

  it("reads each YAML file's raw text", async () => {
    const session = appSession(privateKey, (sent) =>
      pathOf(sent) === WORKFLOWS
        ? { status: 200, json: [entry("ci.yml"), entry("notes.md"), entry("huge.yml", 1e6)] }
        : { status: 200, text: `on: push # ${pathOf(sent)}` },
    );
    const files = await session.run((app) => app.workflowFiles(INSTALLATION, "acme/app", "main"));
    expect(files).toEqual([
      {
        path: ".github/workflows/ci.yml",
        sha: "sha-ci.yml",
        text: "on: push # /repos/acme/app/contents/.github/workflows/ci.yml?ref=main",
      },
    ]);
    const raw = toGitHub(session.sent).at(-1);
    expect(raw?.headers.accept).toBe("application/vnd.github.raw+json");
    expect(raw?.headers.authorization).toBe("Bearer installation-token");
  });

  it("fails when a file cannot be read", async () => {
    const session = appSession(privateKey, (sent) =>
      pathOf(sent) === WORKFLOWS ? { status: 200, json: [entry("ci.yml")] } : { status: 500 },
    );
    const error = await session.fails((app) => app.workflowFiles(INSTALLATION, "acme/app", "main"));
    expect(error.message).toBe("GitHub contents 500");
  });
});

const draft: PullRequestDraft = {
  base: "main",
  branch: "warmbuild/setup",
  title: "Set up Warmbuild",
  body: "Adds the cache.",
  files: [
    { path: ".github/workflows/ci.yml", text: "on: push ✓", sha: "old-ci" },
    { path: ".github/workflows/release.yml", text: "on: tag", sha: "old-release" },
  ],
};

const pullRequestRoute = (failContents: boolean) => (sent: Sent) => {
  const path = pathOf(sent);
  if (path === "/repos/acme/app/git/ref/heads/main") {
    return { status: 200, json: { object: { sha: "base-sha" } } };
  }
  if (path === "/repos/acme/app/git/refs") return { status: 201, json: {} };
  if (path.startsWith("/repos/acme/app/contents/")) {
    return failContents ? { status: 409 } : { status: 200, json: {} };
  }
  if (path === "/repos/acme/app/pulls") {
    return { status: 201, json: { number: 12, html_url: "https://github.com/acme/app/pull/12" } };
  }
  return { status: 404 };
};

describe("GitHub App pull requests", () => {
  it("branches, commits each file in order, then opens the pull request", async () => {
    const session = appSession(privateKey, pullRequestRoute(false));
    const opened = await session.run((app) => app.openPullRequest(INSTALLATION, "acme/app", draft));
    expect(opened).toEqual({ number: 12, url: "https://github.com/acme/app/pull/12" });
    const calls = toGitHub(session.sent);
    expect(calls.map((s) => `${s.method} ${pathOf(s)}`)).toEqual([
      "GET /repos/acme/app/git/ref/heads/main",
      "POST /repos/acme/app/git/refs",
      "PUT /repos/acme/app/contents/.github/workflows/ci.yml",
      "PUT /repos/acme/app/contents/.github/workflows/release.yml",
      "POST /repos/acme/app/pulls",
    ]);
    expect(JSON.parse(calls[1]?.body ?? "")).toEqual({
      ref: "refs/heads/warmbuild/setup",
      sha: "base-sha",
    });
    const commit = JSON.parse(calls[2]?.body ?? "");
    expect(
      new TextDecoder().decode(Uint8Array.from(atob(commit.content), (c) => c.charCodeAt(0))),
    ).toBe("on: push ✓");
    expect(commit).toMatchObject({ sha: "old-ci", branch: "warmbuild/setup" });
  });

  it("stops at the first file GitHub refuses", async () => {
    const session = appSession(privateKey, pullRequestRoute(true));
    const error = await session.fails((app) =>
      app.openPullRequest(INSTALLATION, "acme/app", draft),
    );
    expect(error.message).toBe("GitHub contents 409");
    expect(toGitHub(session.sent).filter((s) => s.method === "PUT")).toHaveLength(1);
  });
});
