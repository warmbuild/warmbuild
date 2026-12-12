import { Effect, Layer } from "effect";
import { beforeAll, describe, expect, it } from "vitest";
import { makeApp } from "../src/app.ts";
import {
  type AppRepository,
  GitHubApp,
  GitHubError,
  type PullRequestDraft,
} from "../src/github.ts";
import { UsageStats } from "../src/usage-stats.ts";
import { accounts, api, codes, fakeGitHub, signIn, testEnv } from "./helpers.ts";

// acme500's installation (alice is an admin, bob a member) sees two of its own repositories and
// one of someone else. The App has no Contents permission, so the private one's files are closed.
const repository = (fullName: string, ownerId: string, isPrivate: boolean): AppRepository => ({
  fullName,
  ownerId,
  private: isPrivate,
  defaultBranch: "main",
});
const CI_YML =
  "on: [push, workflow_dispatch]\njobs:\n  b:\n    runs-on: macos-26\n    steps:\n" +
  "      - uses: warmbuild/action@v1\n      - run: xcodebuild\n";
const github = {
  repos: new Map([
    ["acme500/ios", repository("acme500/iOS", "500", true)],
    ["acme500/site", repository("acme500/site", "500", false)],
    ["someone/else", repository("someone/else", "999", false)],
  ]),
  files: new Map([
    ["acme500/site", [{ path: ".github/workflows/ci.yml", text: CI_YML, sha: "b10b" }]],
  ]),
  workflows: [
    { name: "CI", path: ".github/workflows/ci.yml" },
    { name: "Lint", path: ".github/workflows/lint.yml" },
  ],
  permissions: { actions: "write", metadata: "read" } as Record<string, string>,
  dispatched: [] as Array<string>,
  drafts: [] as Array<PullRequestDraft>,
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
  permissions: () => failWhenDown(() => github.permissions),
  actionsWorkflows: () =>
    failWhenDown(() => (github.permissions.actions ? github.workflows : undefined)),
  dispatchWorkflow: (_installationId, name, path, ref) =>
    failWhenDown(() => {
      github.dispatched.push(`${name} ${path} ${ref}`);
      return "started" as const;
    }),
  openPullRequest: (_installationId, _name, draft) =>
    failWhenDown(() => {
      github.drafts.push(draft);
      return { number: 42, url: "https://github.com/acme500/site/pull/42" };
    }),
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
      files: [{ path: ".github/workflows/ci.yml", text: CI_YML }],
      canOpenPullRequest: false,
      pullRequestBlocked: "permission",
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

const fill = (name: string) =>
  `/api/tenants/500/github/fill?repository=${encodeURIComponent(name)}`;

describe("filling the cache now", () => {
  it("finds the workflows that run the Action and says the App may start them", async () => {
    const response = await alice("GET", fill("acme500/site"));
    expect(response.body).toEqual({
      repository: "acme500/site",
      defaultBranch: "main",
      canDispatch: true,
      blocked: null,
      workflows: [{ name: "CI", path: ".github/workflows/ci.yml" }],
    });
  });

  it("starts them on the default branch for an admin", async () => {
    github.dispatched = [];
    const response = await alice("POST", "/api/tenants/500/github/fill", {
      repository: "acme500/site",
    });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      started: [{ name: "CI", path: ".github/workflows/ci.yml" }],
      withoutTrigger: [],
    });
    expect(github.dispatched).toEqual(["acme500/site .github/workflows/ci.yml main"]);
  });

  it("says why it cannot, without the Actions permission or for a member", async () => {
    const granted = github.permissions;
    github.permissions = { metadata: "read" };
    try {
      const response = await alice("GET", fill("acme500/site"));
      expect(response.body).toEqual(
        expect.objectContaining({
          canDispatch: false,
          blocked: "permission",
          workflows: [{ name: ".github/workflows/ci.yml", path: ".github/workflows/ci.yml" }],
        }),
      );
      const post = await alice("POST", "/api/tenants/500/github/fill", {
        repository: "acme500/site",
      });
      expect(post.status).toBe(403);
    } finally {
      github.permissions = granted;
    }
    expect((await bob("GET", fill("acme500/site"))).body).toEqual(
      expect.objectContaining({ canDispatch: false, blocked: "role" }),
    );
    const byMember = await bob("POST", "/api/tenants/500/github/fill", {
      repository: "acme500/site",
    });
    expect(byMember.status).toBe(403);
  });
});

const PULL_REQUEST_GRANTS = {
  actions: "write",
  contents: "write",
  workflows: "write",
  pull_requests: "write",
  metadata: "read",
};
const openPullRequest = (user: ReturnType<typeof api>) =>
  user("POST", "/api/tenants/500/github/setup-pull-request", { repository: "acme500/site" });

describe("opening the setup pull request", () => {
  it("is offered to an admin once the App may write workflows and pull requests", async () => {
    const granted = github.permissions;
    github.permissions = PULL_REQUEST_GRANTS;
    try {
      expect((await alice("GET", workflows("acme500/site"))).body).toEqual(
        expect.objectContaining({ canOpenPullRequest: true, pullRequestBlocked: null }),
      );
      expect((await bob("GET", workflows("acme500/site"))).body).toEqual(
        expect.objectContaining({ canOpenPullRequest: false, pullRequestBlocked: "role" }),
      );
    } finally {
      github.permissions = granted;
    }
  });

  it("commits the plan the server made, on a new branch, and opens the pull request", async () => {
    const granted = github.permissions;
    github.permissions = PULL_REQUEST_GRANTS;
    github.drafts = [];
    try {
      const response = await openPullRequest(alice);
      expect(response.status).toBe(200);
      expect(response.body).toEqual(
        expect.objectContaining({ number: 42, url: "https://github.com/acme500/site/pull/42" }),
      );
      const draft = github.drafts[0]!;
      expect(draft.base).toBe("main");
      expect(draft.branch).toMatch(/^warmbuild\/set-up-/);
      expect(draft.files.map((file) => [file.path, file.sha])).toEqual([
        [".github/workflows/ci.yml", "b10b"],
      ]);
      expect(draft.files[0]!.text).toContain("id-token: write");
      expect(draft.body).toContain("only reads the cache");
    } finally {
      github.permissions = granted;
    }
  });

  it("is refused without the permissions, and to a member", async () => {
    expect((await openPullRequest(alice)).status).toBe(403);
    const granted = github.permissions;
    github.permissions = PULL_REQUEST_GRANTS;
    try {
      expect((await openPullRequest(bob)).status).toBe(403);
    } finally {
      github.permissions = granted;
    }
  });
});
