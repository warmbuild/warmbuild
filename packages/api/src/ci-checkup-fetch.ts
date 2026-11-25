// Fetching what the CI checkup counts (ci-checkup.ts) from GitHub's REST API, within the 60
// requests an hour GitHub allows without a token: the repository, a page or two of completed runs,
// the newest run of each workflow to learn which ones run on macOS, and the jobs of the newest
// macOS runs. Workflow files come from raw.githubusercontent.com, which is not counted.
import { Array as Arr } from "effect";
import type { GitHubJob, GitHubRun } from "./ci-checkup.ts";
import { isMacJob } from "./ci-checkup.ts";
import { localCallees } from "./checkup-change.ts";
import { workflowSteps } from "./step-category.ts";
import type { WorkflowStep } from "./step-category.ts";
import { localActions, type WorkflowFile } from "./workflow-setup.ts";

const API = "https://api.github.com";
const RAW = "https://raw.githubusercontent.com";
// The most the API returns per page.
const PER_PAGE = 100;
// Jobs are fetched this many at a time: quick, without opening dozens of connections at once.
const CONCURRENCY = 6;
const REPOSITORY = /^[\w.-]+\/[\w.-]+$/;
// GitHub's API answers a large jobs page with a 502 now and then; one more try usually works.
const SERVER_ERROR = 500;
const SERVER_RETRIES = 1;
const RETRY_DELAY_MS = 1000;
// Completed runs that never started a job: a fork's pull request waiting for approval, a run
// skipped by its conditions, one that went stale or whose workflow file did not load.
const NEVER_RAN = new Set(["action_required", "skipped", "stale", "startup_failure"]);

export interface FetchOptions {
  /** Runs to look at: about 30 on the page (1 + 2 + 10 + 30 requests fit 60 an hour). */
  readonly runs: number;
  /** Workflows probed for macOS jobs, most active first. */
  readonly workflows: number;
  /** Pages of completed runs to read. */
  readonly runPages: number;
  /** A GitHub token, for private repositories and a higher limit; never stored. */
  readonly token?: string;
  readonly fetch?: typeof fetch;
}

export type CheckupFailure =
  | { readonly reason: "invalid" }
  | { readonly reason: "not-found" }
  | { readonly reason: "rate-limited"; readonly resetAt?: string }
  | { readonly reason: "no-macos" }
  | { readonly reason: "github"; readonly status: number };

export class CheckupError extends Error {
  readonly failure: CheckupFailure;
  constructor(failure: CheckupFailure) {
    super(`ci checkup: ${failure.reason}`);
    this.failure = failure;
  }
}

export interface CheckupData {
  readonly repository: string;
  readonly isPrivate: boolean;
  readonly runs: ReadonlyArray<GitHubRun>;
  readonly jobs: ReadonlyArray<GitHubJob>;
  readonly workflowSteps: Readonly<Record<string, ReadonlyArray<WorkflowStep>>>;
  /** Every listed run of the macOS workflows, newest first, to measure how often they run. */
  readonly history: ReadonlyArray<GitHubRun>;
  /** The macOS workflows as their files on the default branch: what the proposed change edits. */
  readonly onDefaultBranch: DefaultBranchWorkflows;
  /** Requests GitHub still allows this hour, as it last said. */
  readonly rateRemaining?: number;
}

export interface DefaultBranchWorkflows {
  readonly branch: string;
  readonly workflows: ReadonlyArray<WorkflowFile>;
  /** macOS workflow paths the default branch does not have, or that could not be read. */
  readonly missing: ReadonlyArray<string>;
  /** Local reusable workflows the files call. */
  readonly callees: ReadonlyArray<WorkflowFile>;
  /** Local actions the files use, by `uses:` (`./.github/actions/x`), with their action.yml. */
  readonly actions: ReadonlyArray<WorkflowFile>;
}

/** "owner/name" from what someone typed: a URL, a path or the name itself. */
export const parseRepository = (input: string) => {
  const trimmed = input
    .trim()
    .replace(/^(https?:\/\/)?(www\.)?github\.com\//i, "")
    .replace(/\.git$/i, "")
    .split("/")
    .slice(0, 2)
    .join("/");
  return REPOSITORY.test(trimmed) ? trimmed : undefined;
};

interface Client {
  readonly get: <T>(path: string) => Promise<T>;
  readonly remaining: () => number | undefined;
}

const rateLimited = (response: Response) =>
  (response.status === 403 || response.status === 429) &&
  response.headers.get("x-ratelimit-remaining") === "0";

const resetTime = (response: Response) => {
  const reset = Number(response.headers.get("x-ratelimit-reset"));
  return Number.isFinite(reset) && reset > 0 ? new Date(reset * 1000).toISOString() : undefined;
};

const failureOf = (response: Response): CheckupFailure => {
  if (rateLimited(response)) {
    const resetAt = resetTime(response);
    return resetAt === undefined ? { reason: "rate-limited" } : { reason: "rate-limited", resetAt };
  }
  if (response.status === 404) return { reason: "not-found" };
  return { reason: "github", status: response.status };
};

const headers = (token: string | undefined) => ({
  accept: "application/vnd.github+json",
  "x-github-api-version": "2022-11-28",
  ...(token ? { authorization: `Bearer ${token}` } : {}),
});

const client = (options: FetchOptions): Client => {
  const fetcher = options.fetch ?? fetch;
  let remaining: number | undefined;
  const request = async (path: string, retries: number): Promise<Response> => {
    const response = await fetcher(`${API}${path}`, { headers: headers(options.token) });
    if (response.status < SERVER_ERROR || retries === 0) return response;
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    return request(path, retries - 1);
  };
  const get = async <T>(path: string): Promise<T> => {
    const response = await request(path, SERVER_RETRIES);
    const header = response.headers.get("x-ratelimit-remaining");
    if (header !== null) remaining = Number(header);
    if (!response.ok) throw new CheckupError(failureOf(response));
    return (await response.json()) as T;
  };
  return { get, remaining: () => remaining };
};

/** Runs `task` over `items`, `CONCURRENCY` at a time, keeping their order. */
const inBatches = async <T, R>(items: ReadonlyArray<T>, task: (item: T) => Promise<R>) => {
  const results: Array<R> = [];
  for (let start = 0; start < items.length; start += CONCURRENCY) {
    const batch = items.slice(start, start + CONCURRENCY);
    results.push(...(await Promise.all(batch.map(task))));
  }
  return results;
};

interface RunsPage {
  readonly workflow_runs: ReadonlyArray<GitHubRun>;
}
interface JobsPage {
  readonly jobs: ReadonlyArray<GitHubJob>;
}

const completedRuns = async (github: Client, repository: string, pages: number) => {
  const runs: Array<GitHubRun> = [];
  for (let page = 1; page <= pages; page += 1) {
    const query = `status=completed&per_page=${PER_PAGE}&page=${page}`;
    const path = `/repos/${repository}/actions/runs?${query}`;
    const batch = (await github.get<RunsPage>(path)).workflow_runs;
    runs.push(...batch.filter((run) => !NEVER_RAN.has(run.conclusion ?? "")));
    if (batch.length < PER_PAGE) return runs;
  }
  return runs;
};

/** Jobs of every attempt of a run. */
const runJobs = (github: Client, repository: string, run: GitHubRun) =>
  github
    .get<JobsPage>(
      `/repos/${repository}/actions/runs/${run.id}/jobs?filter=all&per_page=${PER_PAGE}`,
    )
    .then((page) => page.jobs);

/** Workflows by how many of the runs they own, most first. */
const workflowsByActivity = (runs: ReadonlyArray<GitHubRun>) =>
  Object.values(Arr.groupBy(runs, (run) => String(run.workflow_id)))
    .toSorted((left, right) => right.length - left.length)
    .map((group) => group[0].workflow_id);

const newestRunOf = (runs: ReadonlyArray<GitHubRun>, workflowId: number) =>
  runs.find((run) => run.workflow_id === workflowId);

/** Which workflows run on macOS, from each one's newest run; those runs' jobs are kept. */
const probeWorkflows = async (
  github: Client,
  repository: string,
  runs: ReadonlyArray<GitHubRun>,
  limit: number,
) => {
  const probes = workflowsByActivity(runs)
    .slice(0, limit)
    .flatMap((id) => newestRunOf(runs, id) ?? []);
  const jobs = await inBatches(probes, (run) => runJobs(github, repository, run));
  const macWorkflows = new Set(
    probes.filter((_, index) => jobs[index]?.some(isMacJob)).map((run) => run.workflow_id),
  );
  const known = new Map(probes.map((run, index) => [run.id, jobs[index] ?? []]));
  return { macWorkflows, known };
};

/**
 * A file of the repository at a commit or branch; nothing when it cannot be read. Without a token
 * it comes from raw.githubusercontent.com, which does not count against the API's hourly limit.
 */
const fileAt = async (options: FetchOptions, repository: string, ref: string, path: string) => {
  const fetcher = options.fetch ?? fetch;
  const url = options.token
    ? `${API}/repos/${repository}/contents/${path}?ref=${encodeURIComponent(ref)}`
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

/** A workflow file at the commit a run used; nothing when it cannot be read. */
const workflowText = (options: FetchOptions, repository: string, run: GitHubRun) =>
  run.head_sha && run.path.startsWith(".github/")
    ? fileAt(options, repository, run.head_sha, run.path)
    : Promise.resolve(undefined);

/** Files at a branch, split into the ones read and the paths that could not be. */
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

/** A local action's metadata file: action.yml, or action.yaml where that is the name. */
const actionFile = async (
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

/** The macOS workflows on the default branch, and the local reusable workflows they call. */
const defaultBranchWorkflows = async (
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
  const actions = await inBatches(uses, (path) => actionFile(options, repository, branch, path));
  return {
    branch,
    workflows: files,
    missing,
    callees: callees.files,
    actions: actions.flatMap((action) => action ?? []),
  };
};

const workflowFiles = async (
  options: FetchOptions,
  repository: string,
  runs: ReadonlyArray<GitHubRun>,
) => {
  const newest = [...new Map(runs.map((run) => [run.path, run])).values()];
  const texts = await inBatches(newest, (run) => workflowText(options, repository, run));
  return Object.fromEntries(
    newest.map((run, index) => [run.path, workflowSteps(texts[index] ?? "")]),
  );
};

/** Everything the checkup of `input` needs, or a CheckupError saying why not. */
export const fetchCheckupData = async (
  input: string,
  options: FetchOptions,
): Promise<CheckupData> => {
  const repository = parseRepository(input);
  if (repository === undefined) throw new CheckupError({ reason: "invalid" });
  const github = client(options);
  const repo = await github.get<{ full_name: string; private: boolean; default_branch: string }>(
    `/repos/${repository}`,
  );
  const name = repo.full_name;
  const runs = await completedRuns(github, name, options.runPages);
  const { macWorkflows, known } = await probeWorkflows(github, name, runs, options.workflows);
  const history = runs.filter((run) => macWorkflows.has(run.workflow_id));
  const macRuns = history.slice(0, options.runs);
  if (macRuns.length === 0) throw new CheckupError({ reason: "no-macos" });
  const missing = macRuns.filter((run) => !known.has(run.id));
  const fetched = await inBatches(missing, (run) => runJobs(github, name, run));
  const jobsByRun = new Map([
    ...known,
    ...missing.map((run, index) => [run.id, fetched[index] ?? []] as const),
  ]);
  const remaining = github.remaining();
  return {
    repository: name,
    isPrivate: repo.private,
    runs: macRuns,
    jobs: macRuns.flatMap((run) => jobsByRun.get(run.id) ?? []),
    workflowSteps: await workflowFiles(options, name, macRuns),
    history,
    onDefaultBranch: await defaultBranchWorkflows(options, name, repo.default_branch, macRuns),
    ...(remaining === undefined ? {} : { rateRemaining: remaining }),
  };
};
