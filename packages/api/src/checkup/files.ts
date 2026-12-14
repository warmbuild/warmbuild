import { Effect } from "effect";
import { HttpClient } from "effect/http";
import type { GitHubRun } from "./checkup.ts";
import { localCallees } from "./change.ts";
import {
  authorization,
  CONCURRENT_REQUESTS,
  GITHUB_API,
  type GitHubAccess,
} from "./github-client.ts";
import { workflowSteps } from "./step-category.ts";
import { localActions, type WorkflowFile } from "../workflow/setup.ts";

const RAW = "https://raw.githubusercontent.com";
const ACTION_METADATA_NAMES = ["action.yml", "action.yaml"];

export interface DefaultBranchWorkflows {
  readonly branch: string;
  readonly workflows: ReadonlyArray<WorkflowFile>;
  readonly missing: ReadonlyArray<string>;
  readonly callees: ReadonlyArray<WorkflowFile>;
  readonly actions: ReadonlyArray<WorkflowFile>;
}

interface FileSource {
  readonly access: GitHubAccess;
  readonly repository: string;
}

const inParallel = { concurrency: CONCURRENT_REQUESTS } as const;

// Without a token, files come from raw.githubusercontent.com, which does not count against the
// API's hourly limit.
const fileUrl = (source: FileSource, ref: string, path: string) =>
  source.access.token
    ? `${GITHUB_API}/repos/${source.repository}/contents/${path}?ref=${encodeURIComponent(ref)}`
    : `${RAW}/${source.repository}/${ref}/${path}`;

const fileHeaders = (access: GitHubAccess): Record<string, string> => ({
  ...(access.token ? { accept: "application/vnd.github.raw" } : {}),
  ...authorization(access),
});

const readFile = Effect.fnUntraced(function* (source: FileSource, ref: string, path: string) {
  const http = yield* HttpClient.HttpClient;
  const response = yield* http.get(fileUrl(source, ref, path), {
    headers: fileHeaders(source.access),
  });
  if (response.status < 200 || response.status >= 300) return undefined;
  return yield* response.text;
});

// A file that cannot be read, for whatever reason, counts as missing.
const fileAt = (source: FileSource, ref: string, path: string) =>
  readFile(source, ref, path).pipe(Effect.orElseSucceed(() => undefined));

const workflowTextOfRun = (source: FileSource, run: GitHubRun) =>
  run.head_sha && run.path.startsWith(".github/")
    ? fileAt(source, run.head_sha, run.path)
    : Effect.succeed(undefined);

const filesAt = Effect.fnUntraced(function* (
  source: FileSource,
  branch: string,
  paths: ReadonlyArray<string>,
) {
  const texts = yield* Effect.forEach(paths, (path) => fileAt(source, branch, path), inParallel);
  const files = paths.flatMap((path, index) => {
    const text = texts[index];
    return text === undefined ? [] : [{ path, text }];
  });
  return { files, missing: paths.filter((_, index) => texts[index] === undefined) };
});

const actionMetadataFile = Effect.fnUntraced(function* (
  source: FileSource,
  branch: string,
  uses: string,
) {
  const folder = uses.replace(/^\.\//, "");
  for (const name of ACTION_METADATA_NAMES) {
    const text = yield* fileAt(source, branch, `${folder}/${name}`);
    if (text !== undefined) return [{ path: uses, text }];
  }
  return [];
});

const workflowPaths = (runs: ReadonlyArray<GitHubRun>) =>
  [...new Set(runs.map((run) => run.path))].filter((path) => path.startsWith(".github/workflows/"));

export const defaultBranchWorkflows = Effect.fnUntraced(function* (
  source: FileSource,
  branch: string,
  runs: ReadonlyArray<GitHubRun>,
) {
  const { files, missing } = yield* filesAt(source, branch, workflowPaths(runs));
  const callees = yield* filesAt(source, branch, localCallees(files));
  const read = [...files, ...callees.files];
  const uses = [...new Set(read.flatMap((file) => localActions(file.text)))];
  const actions = yield* Effect.forEach(
    uses,
    (path) => actionMetadataFile(source, branch, path),
    inParallel,
  );
  const workflows: DefaultBranchWorkflows = {
    branch,
    workflows: files,
    missing,
    callees: callees.files,
    actions: actions.flat(),
  };
  return workflows;
});

export const workflowStepsOfRuns = Effect.fnUntraced(function* (
  source: FileSource,
  runs: ReadonlyArray<GitHubRun>,
) {
  const newest = [...new Map(runs.map((run) => [run.path, run])).values()];
  const texts = yield* Effect.forEach(newest, (run) => workflowTextOfRun(source, run), inParallel);
  return Object.fromEntries(
    newest.map((run, index) => [run.path, workflowSteps(texts[index] ?? "")]),
  );
});
