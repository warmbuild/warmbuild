import { Context, Effect, Layer, Option, Schema } from "effect";
import { WebConfig } from "../config.ts";
import { gitHubAppApi } from "./app-api.ts";
import type { GitHubAppCredentials } from "./installation-http.ts";
import {
  appOwnsToken,
  exchangeCode,
  fetchInstallations,
  fetchOrgRole,
  fetchUser,
  type OAuthApp,
} from "./user-api.ts";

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

const call = <A>(f: () => Promise<A>) =>
  Effect.tryPromise({
    try: f,
    catch: (e) => new GitHubError({ message: String(e instanceof Error ? e.message : e) }),
  });

export class GitHub extends Context.Service<
  GitHub,
  {
    readonly exchangeCode: (
      code: string,
      redirectUri: string,
    ) => Effect.Effect<string, GitHubError>;
    readonly user: (token: string) => Effect.Effect<GitHubUser, GitHubError>;
    readonly installations: (
      token: string,
    ) => Effect.Effect<ReadonlyArray<GitHubInstallation>, GitHubError>;
    readonly orgRole: (
      token: string,
      org: string,
    ) => Effect.Effect<"admin" | "member" | undefined, GitHubError>;
    // A token of another app lists that app's installations, so it must never sign anyone in here.
    readonly ownsToken: (token: string) => Effect.Effect<boolean, GitHubError>;
  }
>()("warmbuild/GitHub") {
  static readonly live = (options: OAuthApp) =>
    Layer.succeed(GitHub, {
      exchangeCode: (code, redirectUri) => call(() => exchangeCode(options, code, redirectUri)),
      user: (token) => call(() => fetchUser(token)),
      installations: (token) => call(() => fetchInstallations(token)),
      ownsToken: (token) => call(() => appOwnsToken(options, token)),
      orgRole: (token, org) => call(() => fetchOrgRole(token, org)),
    });

  static readonly unconfigured = Layer.succeed(GitHub, {
    exchangeCode: () =>
      Effect.fail(new GitHubError({ message: "the GitHub App is not configured" })),
    user: () => Effect.fail(new GitHubError({ message: "the GitHub App is not configured" })),
    installations: () => Effect.succeed([]),
    orgRole: () => Effect.succeed(undefined),
    ownsToken: () => Effect.succeed(false),
  });

  static readonly layer = Layer.unwrap(
    WebConfig.useSync(({ githubOAuth }) =>
      Option.match(githubOAuth, { onNone: () => GitHub.unconfigured, onSome: GitHub.live }),
    ),
  );
}

export interface AppRepository {
  readonly fullName: string;
  readonly ownerId: string;
  readonly private: boolean;
  readonly defaultBranch: string;
}

export interface WorkflowFile {
  readonly path: string;
  readonly text: string;
  readonly sha?: string | undefined;
}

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

export interface ActionsWorkflow {
  readonly name: string;
  readonly path: string;
}

export type DispatchOutcome = "started" | "no-trigger" | "refused";

const appKeyMissing = () =>
  Effect.fail(new GitHubError({ message: "the GitHub App key is not configured" }));

export class GitHubApp extends Context.Service<
  GitHubApp,
  {
    readonly repository: (
      installationId: string,
      repository: string,
    ) => Effect.Effect<AppRepository | undefined, GitHubError>;
    readonly isCollaborator: (
      installationId: string,
      repository: string,
      login: string,
    ) => Effect.Effect<boolean, GitHubError>;
    readonly loginOf: (
      installationId: string,
      userId: string,
    ) => Effect.Effect<string | undefined, GitHubError>;
    readonly repositories: (
      installationId: string,
    ) => Effect.Effect<ReadonlyArray<AppRepository>, GitHubError>;
    readonly workflowFiles: (
      installationId: string,
      repository: string,
      ref: string,
    ) => Effect.Effect<ReadonlyArray<WorkflowFile> | undefined, GitHubError>;
    readonly permissions: (
      installationId: string,
    ) => Effect.Effect<Readonly<Record<string, string>>, GitHubError>;
    readonly actionsWorkflows: (
      installationId: string,
      repository: string,
    ) => Effect.Effect<ReadonlyArray<ActionsWorkflow> | undefined, GitHubError>;
    readonly openPullRequest: (
      installationId: string,
      repository: string,
      draft: PullRequestDraft,
    ) => Effect.Effect<OpenedPullRequest, GitHubError>;
    readonly dispatchWorkflow: (
      installationId: string,
      repository: string,
      path: string,
      ref: string,
    ) => Effect.Effect<DispatchOutcome, GitHubError>;
  }
>()("warmbuild/GitHubApp") {
  static readonly live = (options: GitHubAppCredentials) => {
    const api = gitHubAppApi(options);
    return Layer.succeed(GitHubApp, {
      repository: (installationId, repository) =>
        call(() => api.repository(installationId, repository)),
      isCollaborator: (installationId, repository, login) =>
        call(() => api.isCollaborator(installationId, repository, login)),
      loginOf: (installationId, userId) => call(() => api.loginOf(installationId, userId)),
      repositories: (installationId) => call(() => api.repositories(installationId)),
      workflowFiles: (installationId, repository, ref) =>
        call(() => api.workflowFiles(installationId, repository, ref)),
      permissions: (installationId) => call(() => api.permissions(installationId)),
      actionsWorkflows: (installationId, repository) =>
        call(() => api.actionsWorkflows(installationId, repository)),
      openPullRequest: (installationId, repository, draft) =>
        call(() => api.openPullRequest(installationId, repository, draft)),
      dispatchWorkflow: (installationId, repository, path, ref) =>
        call(() => api.dispatchWorkflow(installationId, repository, path, ref)),
    });
  };

  static readonly unconfigured = Layer.succeed(GitHubApp, {
    repository: appKeyMissing,
    isCollaborator: appKeyMissing,
    loginOf: appKeyMissing,
    repositories: appKeyMissing,
    workflowFiles: appKeyMissing,
    permissions: appKeyMissing,
    actionsWorkflows: appKeyMissing,
    dispatchWorkflow: appKeyMissing,
    openPullRequest: appKeyMissing,
  });

  static readonly layer = Layer.unwrap(
    WebConfig.useSync(({ githubApp }) =>
      Option.match(githubApp, { onNone: () => GitHubApp.unconfigured, onSome: GitHubApp.live }),
    ),
  );
}
