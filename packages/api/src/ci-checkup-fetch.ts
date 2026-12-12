import { Array as Arr } from "effect";
import type { GitHubJob, GitHubRun } from "./ci-checkup.ts";
import { isMacJob } from "./ci-checkup.ts";
import { inBatches } from "./ci-checkup-batches.ts";
import { defaultBranchWorkflows, GITHUB_API, workflowStepsOfRuns } from "./ci-checkup-files.ts";
import type { WorkflowStep } from "./step-category.ts";
import type { WorkflowFile } from "./workflow-setup.ts";

const MAX_PER_PAGE = 100;
const REPOSITORY = /^[\w.-]+\/[\w.-]+$/;
// GitHub's API answers a large jobs page with a 502 now and then; one more try usually works.
const SERVER_ERROR = 500;
const SERVER_RETRIES = 1;
const RETRY_DELAY_MS = 1000;
const RUN_CONCLUSIONS_WITHOUT_JOBS = new Set([
  "action_required",
  "skipped",
  "stale",
  "startup_failure",
]);

export interface FetchOptions {
  readonly runs: number;
  readonly workflows: number;
  readonly runPages: number;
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
  readonly history: ReadonlyArray<GitHubRun>;
  readonly onDefaultBranch: DefaultBranchWorkflows;
  readonly rateRemaining?: number;
}

export interface DefaultBranchWorkflows {
  readonly branch: string;
  readonly workflows: ReadonlyArray<WorkflowFile>;
  readonly missing: ReadonlyArray<string>;
  readonly callees: ReadonlyArray<WorkflowFile>;
  readonly actions: ReadonlyArray<WorkflowFile>;
}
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
    const response = await fetcher(`${GITHUB_API}${path}`, { headers: headers(options.token) });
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

interface RunsPage {
  readonly workflow_runs: ReadonlyArray<GitHubRun>;
}
interface JobsPage {
  readonly jobs: ReadonlyArray<GitHubJob>;
}

const completedRuns = async (github: Client, repository: string, pages: number) => {
  const runs: Array<GitHubRun> = [];
  for (let page = 1; page <= pages; page += 1) {
    const query = `status=completed&per_page=${MAX_PER_PAGE}&page=${page}`;
    const path = `/repos/${repository}/actions/runs?${query}`;
    const batch = (await github.get<RunsPage>(path)).workflow_runs;
    runs.push(...batch.filter((run) => !RUN_CONCLUSIONS_WITHOUT_JOBS.has(run.conclusion ?? "")));
    if (batch.length < MAX_PER_PAGE) return runs;
  }
  return runs;
};
const runJobs = (github: Client, repository: string, run: GitHubRun) =>
  github
    .get<JobsPage>(
      `/repos/${repository}/actions/runs/${run.id}/jobs?filter=all&per_page=${MAX_PER_PAGE}`,
    )
    .then((page) => page.jobs);
const workflowsByActivity = (runs: ReadonlyArray<GitHubRun>) =>
  Object.values(Arr.groupBy(runs, (run) => String(run.workflow_id)))
    .toSorted((left, right) => right.length - left.length)
    .map((group) => group[0].workflow_id);

const newestRunOf = (runs: ReadonlyArray<GitHubRun>, workflowId: number) =>
  runs.find((run) => run.workflow_id === workflowId);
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
    workflowSteps: await workflowStepsOfRuns(options, name, macRuns),
    history,
    onDefaultBranch: await defaultBranchWorkflows(options, name, repo.default_branch, macRuns),
    ...(remaining === undefined ? {} : { rateRemaining: remaining }),
  };
};
