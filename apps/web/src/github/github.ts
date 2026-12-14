import { Context, Effect, Layer, Option } from "effect";
import { HttpClient } from "effect/http";
import { WebConfig } from "../config.ts";
import { gitHubAppApi } from "./app-api.ts";
import { GitHubError } from "./github-error.ts";
import type { GitHubAppCredentials } from "./installation-http.ts";
import { gitHubUserApi, type OAuthApp } from "./user-api.ts";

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
    Layer.effect(
      GitHub,
      Effect.map(HttpClient.HttpClient, (client) => gitHubUserApi(client, options)),
    );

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
  static readonly live = (options: GitHubAppCredentials) =>
    Layer.effect(
      GitHubApp,
      Effect.flatMap(HttpClient.HttpClient, (client) => gitHubAppApi(client, options)),
    );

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
