import {
  appJwt,
  githubHeaders,
  importAppKey,
  installationToken,
} from "@warmbuild/backend/github-app";
import { Context, Effect, Layer, Schema } from "effect";

export class GitHubError extends Schema.TaggedError<GitHubError>()("GitHubError", {
  message: Schema.String,
}) {}

export interface GitHubUser {
  readonly id: string;
  readonly login: string;
  readonly name: string | null;
  readonly avatarUrl: string | null;
}

export interface GitHubInstallation {
  readonly id: string;
  readonly account: {
    readonly id: string;
    readonly login: string;
    readonly type: "Organization" | "User";
  };
}

// What the web Worker asks GitHub on behalf of a signed-in user (user-to-server tokens).
export class GitHub extends Context.Service<
  GitHub,
  {
    readonly exchangeCode: (
      code: string,
      redirectUri: string,
    ) => Effect.Effect<string, GitHubError>;
    readonly user: (token: string) => Effect.Effect<GitHubUser, GitHubError>;
    // Installations of this app the user can access.
    readonly installations: (
      token: string,
    ) => Effect.Effect<ReadonlyArray<GitHubInstallation>, GitHubError>;
    readonly orgRole: (
      token: string,
      org: string,
    ) => Effect.Effect<"admin" | "member" | undefined, GitHubError>;
    // Whether GitHub issued the token to this App. A token of another app lists that app's
    // installations, so it must never sign anyone in here.
    readonly ownsToken: (token: string) => Effect.Effect<boolean, GitHubError>;
  }
>()("warmbuild/GitHub") {
  static readonly live = (options: { readonly clientId: string; readonly clientSecret: string }) =>
    Layer.succeed(GitHub, {
      exchangeCode: (code, redirectUri) =>
        call(async () => {
          const response = await fetch("https://github.com/login/oauth/access_token", {
            method: "POST",
            headers: {
              accept: "application/json",
              "content-type": "application/json",
              "user-agent": "warmbuild",
            },
            body: JSON.stringify({
              client_id: options.clientId,
              client_secret: options.clientSecret,
              code,
              redirect_uri: redirectUri,
            }),
          });
          const body = (await response.json()) as { access_token?: string; error?: string };
          if (!body.access_token)
            throw new Error(`code exchange: ${body.error ?? response.status}`);
          return body.access_token;
        }),
      user: (token) =>
        call(async () => {
          const u = (await get(token, "/user")) as {
            id: number;
            login: string;
            name: string | null;
            avatar_url: string | null;
          };
          return { id: String(u.id), login: u.login, name: u.name, avatarUrl: u.avatar_url };
        }),
      installations: (token) =>
        call(async () => {
          const out: Array<GitHubInstallation> = [];
          for (let page = 1; page <= 10; page++) {
            const body = (await get(token, `/user/installations?per_page=100&page=${page}`)) as {
              installations: Array<{
                id: number;
                account: { id: number; login: string; type: string };
              }>;
            };
            for (const i of body.installations) {
              out.push({
                id: String(i.id),
                account: {
                  id: String(i.account.id),
                  login: i.account.login,
                  type: i.account.type === "Organization" ? "Organization" : "User",
                },
              });
            }
            if (body.installations.length < 100) break;
          }
          return out;
        }),
      ownsToken: (token) =>
        call(async () => {
          const response = await fetch(
            `https://api.github.com/applications/${encodeURIComponent(options.clientId)}/token`,
            {
              method: "POST",
              headers: {
                authorization: `Basic ${btoa(`${options.clientId}:${options.clientSecret}`)}`,
                accept: "application/vnd.github+json",
                "content-type": "application/json",
                "user-agent": "warmbuild",
                "x-github-api-version": "2022-11-28",
              },
              body: JSON.stringify({ access_token: token }),
            },
          );
          if (response.status === 404 || response.status === 422) return false;
          if (!response.ok) throw new Error(`token check ${response.status}`);
          return true;
        }),
      orgRole: (token, org) =>
        call(async () => {
          const response = await fetch(
            `https://api.github.com/user/memberships/orgs/${encodeURIComponent(org)}`,
            { headers: githubHeaders(token) },
          );
          if (response.status === 404 || response.status === 403) return undefined;
          if (!response.ok) throw new Error(`org membership ${response.status}`);
          const body = (await response.json()) as { state: string; role: string };
          if (body.state !== "active") return undefined;
          return body.role === "admin" ? "admin" : "member";
        }),
    });

  static readonly unconfigured = Layer.succeed(GitHub, {
    exchangeCode: () =>
      Effect.fail(new GitHubError({ message: "the GitHub App is not configured" })),
    user: () => Effect.fail(new GitHubError({ message: "the GitHub App is not configured" })),
    installations: () => Effect.succeed([]),
    orgRole: () => Effect.succeed(undefined),
    ownsToken: () => Effect.succeed(false),
  });
}

const call = <A>(f: () => Promise<A>) =>
  Effect.tryPromise({
    try: f,
    catch: (e) => new GitHubError({ message: String(e instanceof Error ? e.message : e) }),
  });

const get = async (token: string, path: string) => {
  const response = await fetch(`https://api.github.com${path}`, { headers: githubHeaders(token) });
  if (!response.ok) throw new Error(`GitHub ${path.split("?")[0]} ${response.status}`);
  return response.json();
};

export interface AppRepository {
  // owner/name as GitHub spells it.
  readonly fullName: string;
  readonly ownerId: string;
  readonly private: boolean;
  readonly defaultBranch: string;
}

export interface WorkflowFile {
  // From the repository root: `.github/workflows/ios.yml`.
  readonly path: string;
  readonly text: string;
  // The blob's id, which GitHub asks for to replace the file.
  readonly sha?: string | undefined;
}

// A pull request the App opens: the files replaced on a new branch from `base`, in one commit
// each.
export interface PullRequestDraft {
  readonly base: string;
  readonly branch: string;
  readonly title: string;
  readonly body: string;
  readonly files: ReadonlyArray<{
    readonly path: string;
    readonly text: string;
    readonly sha: string;
  }>;
}

export interface OpenedPullRequest {
  readonly number: number;
  readonly url: string;
}

// A workflow as GitHub Actions knows it: `name` is its `name:`, or its path when it has none.
export interface ActionsWorkflow {
  readonly name: string;
  readonly path: string;
}

// What GitHub said to a workflow dispatch: started, or the workflow on that ref has no
// `workflow_dispatch` trigger (422), or the App may not start it (403, 404).
export type DispatchOutcome = "started" | "no-trigger" | "refused";

// The installation's repositories are listed up to this many pages of 100: more than any account
// sets up from one screen, and few enough requests for one dashboard load.
const MAX_REPOSITORY_PAGES = 5;
// Workflow files read per repository; a repository with more gets the first ones by name.
const MAX_WORKFLOW_FILES = 30;
// Larger files are skipped: hand-written workflows are a few KiB, and the plan diffs whole files.
const MAX_WORKFLOW_BYTES = 256 * 1024;
const WORKFLOWS_DIRECTORY = ".github/workflows";

const RepositoryJson = Schema.Struct({
  full_name: Schema.String,
  private: Schema.Boolean,
  default_branch: Schema.String,
  owner: Schema.Struct({ id: Schema.Number }),
});
const InstallationRepositoriesJson = Schema.Struct({ repositories: Schema.Array(RepositoryJson) });
const DirectoryEntryJson = Schema.Struct({
  sha: Schema.String,
  type: Schema.String,
  name: Schema.String,
  path: Schema.String,
  size: Schema.Number,
});
const DirectoryJson = Schema.Array(DirectoryEntryJson);
const InstallationJson = Schema.Struct({
  permissions: Schema.Record(Schema.String, Schema.String),
});
const ActionsWorkflowsJson = Schema.Struct({
  workflows: Schema.Array(
    Schema.Struct({ name: Schema.String, path: Schema.String, state: Schema.String }),
  ),
});
// A repository with more workflows than one page is rare; the first 100 are enough to find the
// ones that run the Action.
const WORKFLOWS_PER_PAGE = 100;
const fileNameOf = (path: string) => path.split("/").at(-1) ?? path;
const RefJson = Schema.Struct({ object: Schema.Struct({ sha: Schema.String }) });
const PullJson = Schema.Struct({ number: Schema.Number, html_url: Schema.String });

// The Contents API takes file contents as base64 of their UTF-8 bytes.
const base64Of = (text: string) => {
  const bytes = new TextEncoder().encode(text);
  const chars = Array.from(bytes, (byte) => String.fromCharCode(byte));
  return btoa(chars.join(""));
};

const failUnlessOk = async (response: Response, what: string) => {
  if (response.ok) return response;
  throw new Error(`GitHub ${what} ${response.status}`);
};

const repositoryView = (json: typeof RepositoryJson.Type): AppRepository => ({
  fullName: json.full_name,
  ownerId: String(json.owner.id),
  private: json.private,
  defaultBranch: json.default_branch,
});

const isWorkflowEntry = (entry: typeof DirectoryEntryJson.Type) =>
  entry.type === "file" && /\.ya?ml$/.test(entry.name) && entry.size <= MAX_WORKFLOW_BYTES;

const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

const contentsPath = (repository: string, path: string, ref: string) =>
  `/repos/${encodePath(repository)}/contents/${encodePath(path)}?ref=${encodeURIComponent(ref)}`;

// What the web Worker asks GitHub as the App, through an account's installation: whether a user
// may read one of its repositories. Used at `warmbuild login` and by the daily re-check, so no user
// token has to be kept. "Collaborator" is GitHub's own answer: explicit collaborators, and for an
// organisation also members with access through the base permission or a team. It does not count
// everyone on a public repository.
export class GitHubApp extends Context.Service<
  GitHubApp,
  {
    // Undefined when the installation cannot see the repository (or it does not exist).
    readonly repository: (
      installationId: string,
      repository: string,
    ) => Effect.Effect<AppRepository | undefined, GitHubError>;
    readonly isCollaborator: (
      installationId: string,
      repository: string,
      login: string,
    ) => Effect.Effect<boolean, GitHubError>;
    // The user's current login (logins can change; ids do not). Undefined when the user is gone.
    readonly loginOf: (
      installationId: string,
      userId: string,
    ) => Effect.Effect<string | undefined, GitHubError>;
    // The repositories the installation can see.
    readonly repositories: (
      installationId: string,
    ) => Effect.Effect<ReadonlyArray<AppRepository>, GitHubError>;
    // The files in `.github/workflows` at a ref. Undefined when the App may not read the
    // repository's contents: a private repository while the App has no Contents permission.
    readonly workflowFiles: (
      installationId: string,
      repository: string,
      ref: string,
    ) => Effect.Effect<ReadonlyArray<WorkflowFile> | undefined, GitHubError>;
    // What the account granted the installation: `{ actions: "write", contents: "read", … }`.
    // An App's new permissions count only once the account accepts them.
    readonly permissions: (
      installationId: string,
    ) => Effect.Effect<Readonly<Record<string, string>>, GitHubError>;
    // The repository's active workflows. Undefined without the Actions permission.
    readonly actionsWorkflows: (
      installationId: string,
      repository: string,
    ) => Effect.Effect<ReadonlyArray<ActionsWorkflow> | undefined, GitHubError>;
    // Commits the files to a new branch and opens a pull request into `base` (the Contents,
    // Workflows and Pull requests write permissions).
    readonly openPullRequest: (
      installationId: string,
      repository: string,
      draft: PullRequestDraft,
    ) => Effect.Effect<OpenedPullRequest, GitHubError>;
    // Starts a workflow on a branch (the Actions write permission).
    readonly dispatchWorkflow: (
      installationId: string,
      repository: string,
      path: string,
      ref: string,
    ) => Effect.Effect<DispatchOutcome, GitHubError>;
  }
>()("warmbuild/GitHubApp") {
  static readonly live = (options: { readonly appId: string; readonly privateKey: string }) => {
    let key: Promise<CryptoKey> | undefined;
    const tokens = new Map<string, { readonly token: string; readonly until: number }>();
    const tokenFor = async (installationId: string) => {
      const hit = tokens.get(installationId);
      if (hit && hit.until > Date.now()) return hit.token;
      key ??= importAppKey(options.privateKey);
      const token = await installationToken(options.appId, await key, installationId);
      // GitHub's installation tokens last an hour.
      tokens.set(installationId, { token, until: Date.now() + 50 * 60_000 });
      return token;
    };
    const request = async (installationId: string, path: string) =>
      fetch(`https://api.github.com${path}`, {
        headers: githubHeaders(await tokenFor(installationId)),
      });
    const post = async (installationId: string, path: string, body: unknown) =>
      fetch(`https://api.github.com${path}`, {
        method: "POST",
        headers: {
          ...githubHeaders(await tokenFor(installationId)),
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });
    const send = async (
      installationId: string,
      method: "PUT" | "POST",
      path: string,
      body: unknown,
    ) =>
      fetch(`https://api.github.com${path}`, {
        method,
        headers: {
          ...githubHeaders(await tokenFor(installationId)),
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });
    const createBranch = async (
      installationId: string,
      repository: string,
      draft: PullRequestDraft,
    ) => {
      const base = await failUnlessOk(
        await request(
          installationId,
          `/repos/${encodePath(repository)}/git/ref/heads/${encodePath(draft.base)}`,
        ),
        "ref",
      );
      const sha = Schema.decodeUnknownSync(RefJson)(await base.json()).object.sha;
      const ref = { ref: `refs/heads/${draft.branch}`, sha };
      await failUnlessOk(
        await send(installationId, "POST", `/repos/${encodePath(repository)}/git/refs`, ref),
        "create branch",
      );
    };
    const commitFile = async (
      installationId: string,
      repository: string,
      draft: PullRequestDraft,
      file: PullRequestDraft["files"][number],
    ) => {
      const body = {
        message: draft.title,
        content: base64Of(file.text),
        sha: file.sha,
        branch: draft.branch,
      };
      await failUnlessOk(
        await send(
          installationId,
          "PUT",
          `/repos/${encodePath(repository)}/contents/${encodePath(file.path)}`,
          body,
        ),
        "contents",
      );
    };
    const appToken = async () => {
      key ??= importAppKey(options.privateKey);
      return appJwt(options.appId, await key);
    };
    const readRaw = async (installationId: string, path: string) => {
      const token = await tokenFor(installationId);
      const headers = { ...githubHeaders(token), accept: "application/vnd.github.raw+json" };
      const response = await fetch(`https://api.github.com${path}`, { headers });
      if (!response.ok) throw new Error(`GitHub contents ${response.status}`);
      return response.text();
    };
    const readWorkflow = async (
      installationId: string,
      repository: string,
      entry: { path: string; sha: string },
      ref: string,
    ) => ({
      path: entry.path,
      sha: entry.sha,
      text: await readRaw(installationId, contentsPath(repository, entry.path, ref)),
    });
    return Layer.succeed(GitHubApp, {
      repository: (installationId, repository) =>
        call(async () => {
          const response = await request(installationId, `/repos/${encodePath(repository)}`);
          if (response.status === 404 || response.status === 403) return undefined;
          if (!response.ok) throw new Error(`GitHub /repos ${response.status}`);
          return repositoryView(Schema.decodeUnknownSync(RepositoryJson)(await response.json()));
        }),
      isCollaborator: (installationId, repository, login) =>
        call(async () => {
          const response = await request(
            installationId,
            `/repos/${encodePath(repository)}/collaborators/${encodeURIComponent(login)}`,
          );
          if (response.status === 204) return true;
          if (response.status === 404) return false;
          throw new Error(`GitHub collaborator check ${response.status}`);
        }),
      loginOf: (installationId, userId) =>
        call(async () => {
          const response = await request(installationId, `/user/${encodeURIComponent(userId)}`);
          if (response.status === 404) return undefined;
          if (!response.ok) throw new Error(`GitHub /user ${response.status}`);
          return ((await response.json()) as { login: string }).login;
        }),
      repositories: (installationId) =>
        call(async () => {
          const out: Array<AppRepository> = [];
          for (let page = 1; page <= MAX_REPOSITORY_PAGES; page++) {
            const path = `/installation/repositories?per_page=100&page=${page}`;
            const response = await request(installationId, path);
            if (!response.ok)
              throw new Error(`GitHub /installation/repositories ${response.status}`);
            const body = Schema.decodeUnknownSync(InstallationRepositoriesJson)(
              await response.json(),
            );
            out.push(...body.repositories.map(repositoryView));
            if (body.repositories.length < 100) break;
          }
          return out;
        }),
      workflowFiles: (installationId, repository, ref) =>
        call(async () => {
          const response = await request(
            installationId,
            contentsPath(repository, WORKFLOWS_DIRECTORY, ref),
          );
          // 403: no Contents permission on a private repository. 404: no workflows directory.
          if (response.status === 403) return undefined;
          if (response.status === 404) return [];
          if (!response.ok) throw new Error(`GitHub contents ${response.status}`);
          const entries = Schema.decodeUnknownSync(DirectoryJson)(await response.json());
          const wanted = entries.filter(isWorkflowEntry).slice(0, MAX_WORKFLOW_FILES);
          return Promise.all(
            wanted.map((entry) => readWorkflow(installationId, repository, entry, ref)),
          );
        }),
      permissions: (installationId) =>
        call(async () => {
          const path = `/app/installations/${encodeURIComponent(installationId)}`;
          const response = await fetch(`https://api.github.com${path}`, {
            headers: githubHeaders(await appToken()),
          });
          if (!response.ok) throw new Error(`GitHub /app/installations ${response.status}`);
          return Schema.decodeUnknownSync(InstallationJson)(await response.json()).permissions;
        }),
      actionsWorkflows: (installationId, repository) =>
        call(async () => {
          const path = `/repos/${encodePath(repository)}/actions/workflows?per_page=${WORKFLOWS_PER_PAGE}`;
          const response = await request(installationId, path);
          if (response.status === 403 || response.status === 404) return undefined;
          if (!response.ok) throw new Error(`GitHub actions/workflows ${response.status}`);
          const body = Schema.decodeUnknownSync(ActionsWorkflowsJson)(await response.json());
          return body.workflows
            .filter((workflow) => workflow.state === "active")
            .map((workflow) => ({ name: workflow.name, path: workflow.path }));
        }),
      openPullRequest: (installationId, repository, draft) =>
        call(async () => {
          await createBranch(installationId, repository, draft);
          // One after the other: each commit moves the branch the next one goes on.
          for (const file of draft.files) {
            await commitFile(installationId, repository, draft, file);
          }
          const pull = {
            title: draft.title,
            body: draft.body,
            head: draft.branch,
            base: draft.base,
          };
          const response = await failUnlessOk(
            await send(installationId, "POST", `/repos/${encodePath(repository)}/pulls`, pull),
            "pulls",
          );
          const json = Schema.decodeUnknownSync(PullJson)(await response.json());
          return { number: json.number, url: json.html_url };
        }),
      dispatchWorkflow: (installationId, repository, path, ref) =>
        call(async () => {
          const workflow = encodeURIComponent(fileNameOf(path));
          const url = `/repos/${encodePath(repository)}/actions/workflows/${workflow}/dispatches`;
          const response = await post(installationId, url, { ref });
          if (response.status === 204) return "started";
          if (response.status === 422) return "no-trigger";
          if (response.status === 403 || response.status === 404) return "refused";
          throw new Error(`GitHub workflow dispatch ${response.status}`);
        }),
    });
  };

  static readonly unconfigured = Layer.succeed(GitHubApp, {
    repository: () =>
      Effect.fail(new GitHubError({ message: "the GitHub App key is not configured" })),
    isCollaborator: () =>
      Effect.fail(new GitHubError({ message: "the GitHub App key is not configured" })),
    loginOf: () =>
      Effect.fail(new GitHubError({ message: "the GitHub App key is not configured" })),
    repositories: () =>
      Effect.fail(new GitHubError({ message: "the GitHub App key is not configured" })),
    workflowFiles: () =>
      Effect.fail(new GitHubError({ message: "the GitHub App key is not configured" })),
    permissions: () =>
      Effect.fail(new GitHubError({ message: "the GitHub App key is not configured" })),
    actionsWorkflows: () =>
      Effect.fail(new GitHubError({ message: "the GitHub App key is not configured" })),
    dispatchWorkflow: () =>
      Effect.fail(new GitHubError({ message: "the GitHub App key is not configured" })),
    openPullRequest: () =>
      Effect.fail(new GitHubError({ message: "the GitHub App key is not configured" })),
  });
}
