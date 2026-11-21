import { Effect, Layer } from "effect";
import { beforeAll, describe, expect, it } from "vitest";
import { makeApp } from "../src/App.ts";
import { type AppRepository, GitHubApp, GitHubError } from "../src/GitHub.ts";
import { UsageStats } from "../src/UsageStats.ts";
import { accounts, api, codes, fakeGitHub, signIn, testEnv } from "./helpers.ts";

// acme500's installation (alice is an admin, bob a member) sees two of its own repositories and
// one of someone else. The App has no Contents permission, so the private one's files are closed.
const repository = (fullName: string, ownerId: string, isPrivate: boolean): AppRepository => ({
  fullName,
  ownerId,
  private: isPrivate,
  defaultBranch: "main",
});
const github = {
  repos: new Map([
    ["acme500/ios", repository("acme500/iOS", "500", true)],
    ["acme500/site", repository("acme500/site", "500", false)],
    ["someone/else", repository("someone/else", "999", false)],
  ]),
  files: new Map([["acme500/site", [{ path: ".github/workflows/ci.yml", text: "on: push\n" }]]]),
  collaborators: new Set(["acme500/site:bob"]),
  down: false,
};
const failWhenDown = <A>(value: () => A) =>
  github.down ? Effect.fail(new GitHubError({ message: "503" })) : Effect.sync(value);

const fakeApp = Layer.succeed(GitHubApp, {
  repository: (_installationId, name) => failWhenDown(() => github.repos.get(name.toLowerCase())),
  isCollaborator: (_installationId, name, login) =>
    failWhenDown(() => github.collaborators.has(`${name.toLowerCase()}:${login}`)),
  loginOf: () => Effect.succeed(undefined),
  repositories: (installationId) =>
    failWhenDown(() => (installationId === "inst-500" ? [...github.repos.values()] : [])),
  workflowFiles: (_installationId, name) =>
    failWhenDown(() => github.files.get(name.toLowerCase())),
});

const app = makeApp(testEnv, {
  github: fakeGitHub(accounts, codes),
  githubApp: fakeApp,
  stats: UsageStats.unavailable,
});

let alice: ReturnType<typeof api>;
let bob: ReturnType<typeof api>;
let eve: ReturnType<typeof api>;

beforeAll(async () => {
  alice = api(app, await signIn(app, "code-alice"));
  bob = api(app, await signIn(app, "code-bob"));
  eve = api(app, await signIn(app, "code-eve"));
});

const workflows = (name: string) =>
  `/api/tenants/500/github/workflows?repository=${encodeURIComponent(name)}`;

describe("setting up CI", () => {
  it("lists the account's own repositories to an admin", async () => {
    const response = await alice("GET", "/api/tenants/500/github/repositories");
    expect(response.status).toBe(200);
    expect(response.body).toEqual([
      { fullName: "acme500/iOS", private: true, defaultBranch: "main" },
      { fullName: "acme500/site", private: false, defaultBranch: "main" },
    ]);
  });

  it("does not list them to a member", async () => {
    expect((await bob("GET", "/api/tenants/500/github/repositories")).status).toBe(403);
  });

  it("reads a public repository's workflows", async () => {
    const response = await alice("GET", workflows("acme500/site"));
    expect(response.body).toEqual({
      repository: "acme500/site",
      defaultBranch: "main",
      readable: true,
      files: [{ path: ".github/workflows/ci.yml", text: "on: push\n" }],
    });
  });

  it("says when the App may not read a private repository's files", async () => {
    const response = await alice("GET", workflows("acme500/ios"));
    expect(response.status).toBe(200);
    expect(response.body).toEqual(
      expect.objectContaining({ repository: "acme500/iOS", readable: false, files: [] }),
    );
  });

  it("gives a member only the repositories they collaborate on", async () => {
    expect((await bob("GET", workflows("acme500/site"))).status).toBe(200);
    expect((await bob("GET", workflows("acme500/ios"))).status).toBe(404);
  });

  it("does not read another owner's repository, or a malformed name", async () => {
    expect((await alice("GET", workflows("someone/else"))).status).toBe(404);
    expect((await alice("GET", workflows("../etc"))).status).toBe(404);
    expect((await eve("GET", workflows("acme500/site"))).status).toBe(404);
  });

  it("answers 502 while GitHub is down", async () => {
    github.down = true;
    try {
      const response = await alice("GET", workflows("acme500/site"));
      expect(response.status).toBe(502);
      expect(response.body).toEqual(expect.objectContaining({ _tag: "GitHubUnavailable" }));
    } finally {
      github.down = false;
    }
  });
});
