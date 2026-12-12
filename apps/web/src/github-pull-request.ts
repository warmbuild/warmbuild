import { Schema } from "effect";
import type { OpenedPullRequest, PullRequestDraft } from "./github.ts";
import { PullJson, RefJson } from "./github-app-json.ts";
import type { InstallationHttp } from "./github-installation-http.ts";
import { base64Of, encodePath, failUnlessOk } from "./github-requests.ts";

interface PullRequestTarget {
  readonly http: InstallationHttp;
  readonly installationId: string;
  readonly repository: string;
  readonly draft: PullRequestDraft;
}

const createBranch = async ({ http, installationId, repository, draft }: PullRequestTarget) => {
  const base = await failUnlessOk(
    await http.request(
      installationId,
      `/repos/${encodePath(repository)}/git/ref/heads/${encodePath(draft.base)}`,
    ),
    "ref",
  );
  const sha = Schema.decodeUnknownSync(RefJson)(await base.json()).object.sha;
  const ref = { ref: `refs/heads/${draft.branch}`, sha };
  await failUnlessOk(
    await http.send(installationId, "POST", `/repos/${encodePath(repository)}/git/refs`, ref),
    "create branch",
  );
};

const commitFile = async (
  { http, installationId, repository, draft }: PullRequestTarget,
  file: PullRequestDraft["files"][number],
) => {
  const body = {
    message: draft.title,
    content: base64Of(file.text),
    sha: file.sha,
    branch: draft.branch,
  };
  await failUnlessOk(
    await http.send(
      installationId,
      "PUT",
      `/repos/${encodePath(repository)}/contents/${encodePath(file.path)}`,
      body,
    ),
    "contents",
  );
};

export const openPullRequest = async (target: PullRequestTarget): Promise<OpenedPullRequest> => {
  const { http, installationId, repository, draft } = target;
  await createBranch(target);
  // One after the other: each commit moves the branch the next one goes on.
  for (const file of draft.files) {
    await commitFile(target, file);
  }
  const pull = {
    title: draft.title,
    body: draft.body,
    head: draft.branch,
    base: draft.base,
  };
  const response = await failUnlessOk(
    await http.send(installationId, "POST", `/repos/${encodePath(repository)}/pulls`, pull),
    "pulls",
  );
  const json = Schema.decodeUnknownSync(PullJson)(await response.json());
  return { number: json.number, url: json.html_url };
};
