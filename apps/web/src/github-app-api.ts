import { Schema } from "effect";
import type { AppRepository, DispatchOutcome, PullRequestDraft } from "./github.ts";
import {
  ActionsWorkflowsJson,
  DirectoryJson,
  InstallationJson,
  InstallationRepositoriesJson,
  isWorkflowEntry,
  RepositoryJson,
  repositoryView,
} from "./github-app-json.ts";
import {
  type GitHubAppCredentials,
  type InstallationHttp,
  installationHttp,
} from "./github-installation-http.ts";
import { openPullRequest } from "./github-pull-request.ts";
import { contentsPath, encodePath } from "./github-requests.ts";

const REPOSITORIES_PER_PAGE = 100;
const MAX_REPOSITORY_PAGES = 5;
const MAX_WORKFLOW_FILES = 30;
const WORKFLOWS_PER_PAGE = 100;
const WORKFLOWS_DIRECTORY = ".github/workflows";
const NO_CONTENTS_PERMISSION = 403;
const NO_WORKFLOWS_DIRECTORY = 404;

const fileNameOf = (path: string) => path.split("/").at(-1) ?? path;

const readWorkflow = async (
  http: InstallationHttp,
  installationId: string,
  repository: string,
  entry: { path: string; sha: string },
  ref: string,
) => ({
  path: entry.path,
  sha: entry.sha,
  text: await http.readRaw(installationId, contentsPath(repository, entry.path, ref)),
});

const listRepositories = async (http: InstallationHttp, installationId: string) => {
  const out: Array<AppRepository> = [];
  for (let page = 1; page <= MAX_REPOSITORY_PAGES; page++) {
    const path = `/installation/repositories?per_page=${REPOSITORIES_PER_PAGE}&page=${page}`;
    const response = await http.request(installationId, path);
    if (!response.ok) throw new Error(`GitHub /installation/repositories ${response.status}`);
    const body = Schema.decodeUnknownSync(InstallationRepositoriesJson)(await response.json());
    out.push(...body.repositories.map(repositoryView));
    if (body.repositories.length < REPOSITORIES_PER_PAGE) break;
  }
  return out;
};

const workflowFiles = async (
  http: InstallationHttp,
  installationId: string,
  repository: string,
  ref: string,
) => {
  const path = contentsPath(repository, WORKFLOWS_DIRECTORY, ref);
  const response = await http.request(installationId, path);
  if (response.status === NO_CONTENTS_PERMISSION) return undefined;
  if (response.status === NO_WORKFLOWS_DIRECTORY) return [];
  if (!response.ok) throw new Error(`GitHub contents ${response.status}`);
  const entries = Schema.decodeUnknownSync(DirectoryJson)(await response.json());
  const wanted = entries.filter(isWorkflowEntry).slice(0, MAX_WORKFLOW_FILES);
  return Promise.all(
    wanted.map((entry) => readWorkflow(http, installationId, repository, entry, ref)),
  );
};

export const gitHubAppApi = (options: GitHubAppCredentials) => {
  const http = installationHttp(options);
  return {
    repository: async (installationId: string, repository: string) => {
      const response = await http.request(installationId, `/repos/${encodePath(repository)}`);
      if (response.status === 404 || response.status === 403) return undefined;
      if (!response.ok) throw new Error(`GitHub /repos ${response.status}`);
      return repositoryView(Schema.decodeUnknownSync(RepositoryJson)(await response.json()));
    },
    isCollaborator: async (installationId: string, repository: string, login: string) => {
      const response = await http.request(
        installationId,
        `/repos/${encodePath(repository)}/collaborators/${encodeURIComponent(login)}`,
      );
      if (response.status === 204) return true;
      if (response.status === 404) return false;
      throw new Error(`GitHub collaborator check ${response.status}`);
    },
    loginOf: async (installationId: string, userId: string) => {
      const response = await http.request(installationId, `/user/${encodeURIComponent(userId)}`);
      if (response.status === 404) return undefined;
      if (!response.ok) throw new Error(`GitHub /user ${response.status}`);
      return ((await response.json()) as { login: string }).login;
    },
    repositories: (installationId: string) => listRepositories(http, installationId),
    workflowFiles: (installationId: string, repository: string, ref: string) =>
      workflowFiles(http, installationId, repository, ref),
    permissions: async (installationId: string) => {
      const response = await http.asApp(`/app/installations/${encodeURIComponent(installationId)}`);
      if (!response.ok) throw new Error(`GitHub /app/installations ${response.status}`);
      return Schema.decodeUnknownSync(InstallationJson)(await response.json()).permissions;
    },
    actionsWorkflows: async (installationId: string, repository: string) => {
      const path = `/repos/${encodePath(repository)}/actions/workflows?per_page=${WORKFLOWS_PER_PAGE}`;
      const response = await http.request(installationId, path);
      if (response.status === 403 || response.status === 404) return undefined;
      if (!response.ok) throw new Error(`GitHub actions/workflows ${response.status}`);
      const body = Schema.decodeUnknownSync(ActionsWorkflowsJson)(await response.json());
      return body.workflows
        .filter((workflow) => workflow.state === "active")
        .map((workflow) => ({ name: workflow.name, path: workflow.path }));
    },
    openPullRequest: (installationId: string, repository: string, draft: PullRequestDraft) =>
      openPullRequest({ http, installationId, repository, draft }),
    dispatchWorkflow: async (
      installationId: string,
      repository: string,
      path: string,
      ref: string,
    ): Promise<DispatchOutcome> => {
      const workflow = encodeURIComponent(fileNameOf(path));
      const url = `/repos/${encodePath(repository)}/actions/workflows/${workflow}/dispatches`;
      const response = await http.send(installationId, "POST", url, { ref });
      if (response.status === 204) return "started";
      if (response.status === 422) return "no-trigger";
      if (response.status === 403 || response.status === 404) return "refused";
      throw new Error(`GitHub workflow dispatch ${response.status}`);
    },
  };
};
