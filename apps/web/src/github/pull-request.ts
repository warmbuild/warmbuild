import { Effect } from "effect";
import type { PullRequestDraft } from "./github.ts";
import { PullJson, RefJson } from "./app-json.ts";
import type { InstallationHttp } from "./installation-http.ts";
import { base64Of, encodePath, okJson, requireOk } from "./requests.ts";

interface PullRequestTarget {
  readonly http: InstallationHttp;
  readonly installationId: string;
  readonly repository: string;
  readonly draft: PullRequestDraft;
}

const createBranch = ({ http, installationId, repository, draft }: PullRequestTarget) =>
  Effect.gen(function* () {
    const basePath = `/repos/${encodePath(repository)}/git/ref/heads/${encodePath(draft.base)}`;
    const base = yield* http
      .get(installationId, basePath)
      .pipe(Effect.flatMap(okJson(RefJson, "GitHub ref")));
    const ref = { ref: `refs/heads/${draft.branch}`, sha: base.object.sha };
    yield* http
      .send(installationId, "POST", `/repos/${encodePath(repository)}/git/refs`, ref)
      .pipe(Effect.flatMap(requireOk("GitHub create branch")));
  });

const commitFile = (
  { http, installationId, repository, draft }: PullRequestTarget,
  file: PullRequestDraft["files"][number],
) => {
  const body = {
    message: draft.title,
    content: base64Of(file.text),
    sha: file.sha,
    branch: draft.branch,
  };
  const path = `/repos/${encodePath(repository)}/contents/${encodePath(file.path)}`;
  return http
    .send(installationId, "PUT", path, body)
    .pipe(Effect.flatMap(requireOk("GitHub contents")));
};

export const openPullRequest = (target: PullRequestTarget) =>
  Effect.gen(function* () {
    const { http, installationId, repository, draft } = target;
    yield* createBranch(target);
    // One after the other: each commit moves the branch the next one goes on.
    yield* Effect.forEach(draft.files, (file) => commitFile(target, file), { discard: true });
    const pull = {
      title: draft.title,
      body: draft.body,
      head: draft.branch,
      base: draft.base,
    };
    const json = yield* http
      .send(installationId, "POST", `/repos/${encodePath(repository)}/pulls`, pull)
      .pipe(Effect.flatMap(okJson(PullJson, "GitHub pulls")));
    return { number: json.number, url: json.html_url };
  });
