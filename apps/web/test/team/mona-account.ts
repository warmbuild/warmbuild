import { sha256Hex } from "@warmbuild/backend/crypto";
import { Effect, Layer } from "effect";
import { GitHubApp, type GitHubInstallation } from "../../src/github/github.ts";
import { GitHubError } from "../../src/github/github-error.ts";
import { type SubjectStats, UsageStats } from "../../src/usage-stats.ts";
import { api, fakeGitHub, makeApp, signIn, testEnv, type FakeAccount } from "../helpers.ts";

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

export const github = {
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
export const subjects: Array<SubjectStats> = [];
const stats = Layer.succeed(UsageStats, {
  forTenant: () => Effect.succeed({ available: true, days: [], timeSavedMs: 0 }),
  bySubject: () => Effect.succeed(subjects),
});

export const app = makeApp({
  github: fakeGitHub(accounts, codes),
  githubApp: fakeApp,
  stats,
});
export const cli = (body: Record<string, unknown>) =>
  api(app, undefined)("POST", "/api/cli/login", body, false);
export const tokenRow = async (token: string) =>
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

export const signInMonaTeam = async () => {
  const team = {
    mona: api(app, await signIn(app, "code-mona")),
    erin: api(app, await signIn(app, "code-erin")),
    carlWeb: api(app, await signIn(app, "code-carl")),
  };
  await testEnv.DB.prepare("UPDATE tenants SET status = 'approved' WHERE id = '700'").run();
  return team;
};
