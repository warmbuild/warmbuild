import { inBatches } from "./ci-checkup-batches.ts";
import type { GitHubRun } from "./ci-checkup.ts";
import type { DefaultBranchWorkflows, FetchOptions } from "./ci-checkup-fetch.ts";
import { localCallees } from "./checkup-change.ts";
import { workflowSteps } from "./step-category.ts";
import { localActions, type WorkflowFile } from "./workflow-setup.ts";

export const GITHUB_API = "https://api.github.com";
const RAW = "https://raw.githubusercontent.com";

// Without a token, files come from raw.githubusercontent.com, which does not count against the
// API's hourly limit.
const fileAt = async (options: FetchOptions, repository: string, ref: string, path: string) => {
  const fetcher = options.fetch ?? fetch;
  const url = options.token
    ? `${GITHUB_API}/repos/${repository}/contents/${path}?ref=${encodeURIComponent(ref)}`
    : `${RAW}/${repository}/${ref}/${path}`;
  const accept = options.token ? { accept: "application/vnd.github.raw" } : {};
  try {
    const auth = options.token ? { authorization: `Bearer ${options.token}` } : {};
    const response = await fetcher(url, { headers: { ...accept, ...auth } });
    return response.ok ? await response.text() : undefined;
  } catch {
    return undefined;
  }
};

const workflowTextOfRun = (options: FetchOptions, repository: string, run: GitHubRun) =>
  run.head_sha && run.path.startsWith(".github/")
    ? fileAt(options, repository, run.head_sha, run.path)
    : Promise.resolve(undefined);

const filesAt = async (
  options: FetchOptions,
  repository: string,
  branch: string,
  paths: ReadonlyArray<string>,
) => {
  const texts = await inBatches(paths, (path) => fileAt(options, repository, branch, path));
  const files = paths.flatMap((path, index) => {
    const text = texts[index];
    return text === undefined ? [] : [{ path, text }];
  });
  return { files, missing: paths.filter((_, index) => texts[index] === undefined) };
};

const actionMetadataFile = async (
  options: FetchOptions,
  repository: string,
  branch: string,
  uses: string,
): Promise<WorkflowFile | undefined> => {
  const folder = uses.replace(/^\.\//, "");
  for (const name of ["action.yml", "action.yaml"]) {
    const text = await fileAt(options, repository, branch, `${folder}/${name}`);
    if (text !== undefined) return { path: uses, text };
  }
  return undefined;
};

export const defaultBranchWorkflows = async (
  options: FetchOptions,
  repository: string,
  branch: string,
  runs: ReadonlyArray<GitHubRun>,
): Promise<DefaultBranchWorkflows> => {
  const paths = [...new Set(runs.map((run) => run.path))].filter((path) =>
    path.startsWith(".github/workflows/"),
  );
  const { files, missing } = await filesAt(options, repository, branch, paths);
  const callees = await filesAt(options, repository, branch, localCallees(files));
  const read = [...files, ...callees.files];
  const uses = [...new Set(read.flatMap((file) => localActions(file.text)))];
  const actions = await inBatches(uses, (path) =>
    actionMetadataFile(options, repository, branch, path),
  );
  return {
    branch,
    workflows: files,
    missing,
    callees: callees.files,
    actions: actions.flatMap((action) => action ?? []),
  };
};

export const workflowStepsOfRuns = async (
  options: FetchOptions,
  repository: string,
  runs: ReadonlyArray<GitHubRun>,
) => {
  const newest = [...new Map(runs.map((run) => [run.path, run])).values()];
  const texts = await inBatches(newest, (run) => workflowTextOfRun(options, repository, run));
  return Object.fromEntries(
    newest.map((run, index) => [run.path, workflowSteps(texts[index] ?? "")]),
  );
};
