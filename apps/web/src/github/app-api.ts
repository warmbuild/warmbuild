import { Effect } from "effect";
import { type HttpClient, HttpClientResponse } from "effect/http";
import type { AppRepository, DispatchOutcome, PullRequestDraft } from "./github.ts";
import { unexpectedStatus } from "./github-error.ts";
import {
  ActionsWorkflowsJson,
  DirectoryJson,
  InstallationJson,
  InstallationRepositoriesJson,
  isWorkflowEntry,
  LoginJson,
  RepositoryJson,
  repositoryView,
} from "./app-json.ts";
import {
  type GitHubAppCredentials,
  type InstallationHttp,
  installationHttp,
} from "./installation-http.ts";
import { openPullRequest } from "./pull-request.ts";
import { contentsPath, encodePath, jsonBody, okJson } from "./requests.ts";

const REPOSITORIES_PER_PAGE = 100;
const MAX_REPOSITORY_PAGES = 5;
const MAX_WORKFLOW_FILES = 30;
const WORKFLOWS_PER_PAGE = 100;
const WORKFLOWS_DIRECTORY = ".github/workflows";
const NO_CONTENTS_PERMISSION = 403;
const NO_WORKFLOWS_DIRECTORY = 404;

const fileNameOf = (path: string) => path.split("/").at(-1) ?? path;

const nothing = () => Effect.succeed(undefined);

const readWorkflow = (
  http: InstallationHttp,
  installationId: string,
  repository: string,
  entry: { path: string; sha: string },
  ref: string,
) =>
  Effect.map(http.readRaw(installationId, contentsPath(repository, entry.path, ref)), (text) => ({
    path: entry.path,
    sha: entry.sha,
    text,
  }));

const listRepositories = (http: InstallationHttp, installationId: string) =>
  Effect.gen(function* () {
    const out: Array<AppRepository> = [];
    for (let page = 1; page <= MAX_REPOSITORY_PAGES; page++) {
      const path = `/installation/repositories?per_page=${REPOSITORIES_PER_PAGE}&page=${page}`;
      const body = yield* http
        .get(installationId, path)
        .pipe(
          Effect.flatMap(okJson(InstallationRepositoriesJson, "GitHub /installation/repositories")),
        );
      out.push(...body.repositories.map(repositoryView));
      if (body.repositories.length < REPOSITORIES_PER_PAGE) break;
    }
    return out;
  });

const workflowFiles = (
  http: InstallationHttp,
  installationId: string,
  repository: string,
  ref: string,
) =>
  http.get(installationId, contentsPath(repository, WORKFLOWS_DIRECTORY, ref)).pipe(
    Effect.flatMap(
      HttpClientResponse.matchStatus({
        [NO_CONTENTS_PERMISSION]: nothing,
        [NO_WORKFLOWS_DIRECTORY]: () => Effect.succeed([]),
        "2xx": (ok) =>
          Effect.flatMap(jsonBody(DirectoryJson)(ok), (entries) =>
            Effect.forEach(
              entries.filter(isWorkflowEntry).slice(0, MAX_WORKFLOW_FILES),
              (entry) => readWorkflow(http, installationId, repository, entry, ref),
              { concurrency: "unbounded" },
            ),
          ),
        orElse: unexpectedStatus("GitHub contents"),
      }),
    ),
  );

const dispatchOutcome = HttpClientResponse.matchStatus({
  204: () => Effect.succeed<DispatchOutcome>("started"),
  422: () => Effect.succeed<DispatchOutcome>("no-trigger"),
  403: () => Effect.succeed<DispatchOutcome>("refused"),
  404: () => Effect.succeed<DispatchOutcome>("refused"),
  orElse: unexpectedStatus("GitHub workflow dispatch"),
});

export const gitHubAppApi = (client: HttpClient.HttpClient, options: GitHubAppCredentials) =>
  Effect.map(installationHttp(client, options), (http) => ({
    repository: (installationId: string, repository: string) =>
      http.get(installationId, `/repos/${encodePath(repository)}`).pipe(
        Effect.flatMap(
          HttpClientResponse.matchStatus({
            403: nothing,
            404: nothing,
            "2xx": (ok) => Effect.map(jsonBody(RepositoryJson)(ok), repositoryView),
            orElse: unexpectedStatus("GitHub /repos"),
          }),
        ),
      ),
    isCollaborator: (installationId: string, repository: string, login: string) =>
      http
        .get(
          installationId,
          `/repos/${encodePath(repository)}/collaborators/${encodeURIComponent(login)}`,
        )
        .pipe(
          Effect.flatMap(
            HttpClientResponse.matchStatus({
              204: () => Effect.succeed(true),
              404: () => Effect.succeed(false),
              orElse: unexpectedStatus("GitHub collaborator check"),
            }),
          ),
        ),
    loginOf: (installationId: string, userId: string) =>
      http.get(installationId, `/user/${encodeURIComponent(userId)}`).pipe(
        Effect.flatMap(
          HttpClientResponse.matchStatus({
            404: nothing,
            "2xx": (ok) => Effect.map(jsonBody(LoginJson)(ok), (user) => user.login),
            orElse: unexpectedStatus("GitHub /user"),
          }),
        ),
      ),
    repositories: (installationId: string) => listRepositories(http, installationId),
    workflowFiles: (installationId: string, repository: string, ref: string) =>
      workflowFiles(http, installationId, repository, ref),
    permissions: (installationId: string) =>
      http.asApp(`/app/installations/${encodeURIComponent(installationId)}`).pipe(
        Effect.flatMap(okJson(InstallationJson, "GitHub /app/installations")),
        Effect.map((installation) => installation.permissions),
      ),
    actionsWorkflows: (installationId: string, repository: string) =>
      http
        .get(
          installationId,
          `/repos/${encodePath(repository)}/actions/workflows?per_page=${WORKFLOWS_PER_PAGE}`,
        )
        .pipe(
          Effect.flatMap(
            HttpClientResponse.matchStatus({
              403: nothing,
              404: nothing,
              "2xx": (ok) =>
                Effect.map(jsonBody(ActionsWorkflowsJson)(ok), (body) =>
                  body.workflows
                    .filter((workflow) => workflow.state === "active")
                    .map((workflow) => ({ name: workflow.name, path: workflow.path })),
                ),
              orElse: unexpectedStatus("GitHub actions/workflows"),
            }),
          ),
        ),
    openPullRequest: (installationId: string, repository: string, draft: PullRequestDraft) =>
      openPullRequest({ http, installationId, repository, draft }),
    dispatchWorkflow: (installationId: string, repository: string, path: string, ref: string) => {
      const workflow = encodeURIComponent(fileNameOf(path));
      const url = `/repos/${encodePath(repository)}/actions/workflows/${workflow}/dispatches`;
      return http.send(installationId, "POST", url, { ref }).pipe(Effect.flatMap(dispatchOutcome));
    },
  }));
