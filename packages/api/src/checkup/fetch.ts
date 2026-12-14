import { Array as Arr, Effect } from "effect";
import { FetchHttpClient } from "effect/http";
import type { GitHubJob, GitHubRun } from "./checkup.ts";
import { isMacJob } from "./checkup.ts";
import {
  type DefaultBranchWorkflows,
  defaultBranchWorkflows,
  workflowStepsOfRuns,
} from "./files.ts";
import {
  CheckupError,
  CONCURRENT_REQUESTS,
  type GitHubApi,
  makeGitHubApi,
} from "./github-client.ts";
import { JobsPage, Repository, RunsPage } from "./github-schemas.ts";
import type { WorkflowStep } from "./step-category.ts";

export { CheckupError, type CheckupFailure } from "./github-client.ts";
export type { DefaultBranchWorkflows } from "./files.ts";

const MAX_PER_PAGE = 100;
const REPOSITORY = /^[\w.-]+\/[\w.-]+$/;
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

const inParallel = { concurrency: CONCURRENT_REQUESTS } as const;

const hasJobs = (run: GitHubRun) => !RUN_CONCLUSIONS_WITHOUT_JOBS.has(run.conclusion ?? "");

const completedRuns = Effect.fnUntraced(function* (
  github: GitHubApi,
  repository: string,
  pages: number,
) {
  const runs: Array<GitHubRun> = [];
  for (let page = 1; page <= pages; page += 1) {
    const query = `status=completed&per_page=${MAX_PER_PAGE}&page=${page}`;
    const path = `/repos/${repository}/actions/runs?${query}`;
    const batch = yield* github.getJson(path, RunsPage);
    runs.push(...batch.workflow_runs.filter(hasJobs));
    if (batch.workflow_runs.length < MAX_PER_PAGE) return runs;
  }
  return runs;
});

const runJobs = Effect.fnUntraced(function* (
  github: GitHubApi,
  repository: string,
  run: GitHubRun,
) {
  const query = `filter=all&per_page=${MAX_PER_PAGE}`;
  const page = yield* github.getJson(
    `/repos/${repository}/actions/runs/${run.id}/jobs?${query}`,
    JobsPage,
  );
  return page.jobs;
});

const workflowsByActivity = (runs: ReadonlyArray<GitHubRun>) =>
  Object.values(Arr.groupBy(runs, (run) => String(run.workflow_id)))
    .toSorted((left, right) => right.length - left.length)
    .map((group) => group[0].workflow_id);

const newestRunOf = (runs: ReadonlyArray<GitHubRun>, workflowId: number) =>
  runs.find((run) => run.workflow_id === workflowId);

// The newest run of each of the busiest workflows tells which workflows run on macOS.
const probeWorkflows = Effect.fnUntraced(function* (
  github: GitHubApi,
  repository: string,
  runs: ReadonlyArray<GitHubRun>,
  limit: number,
) {
  const probes = workflowsByActivity(runs)
    .slice(0, limit)
    .flatMap((id) => newestRunOf(runs, id) ?? []);
  const jobs = yield* Effect.forEach(probes, (run) => runJobs(github, repository, run), inParallel);
  const macWorkflows = new Set(
    probes.filter((_, index) => jobs[index]?.some(isMacJob)).map((run) => run.workflow_id),
  );
  const known = new Map(probes.map((run, index) => [run.id, jobs[index] ?? []]));
  return { macWorkflows, known };
});

const jobsOfRuns = Effect.fnUntraced(function* (
  github: GitHubApi,
  repository: string,
  runs: ReadonlyArray<GitHubRun>,
  known: ReadonlyMap<number, ReadonlyArray<GitHubJob>>,
) {
  const missing = runs.filter((run) => !known.has(run.id));
  const fetched = yield* Effect.forEach(
    missing,
    (run) => runJobs(github, repository, run),
    inParallel,
  );
  const jobsByRun = new Map([
    ...known,
    ...missing.map((run, index) => [run.id, fetched[index] ?? []] as const),
  ]);
  return runs.flatMap((run) => jobsByRun.get(run.id) ?? []);
});

export const checkupData = Effect.fn("checkupData")(function* (
  input: string,
  options: FetchOptions,
) {
  const repository = parseRepository(input);
  if (repository === undefined) return yield* new CheckupError({ failure: { reason: "invalid" } });
  const access = options.token ? { token: options.token } : {};
  const github = yield* makeGitHubApi(access);
  const repo = yield* github.getJson(`/repos/${repository}`, Repository);
  const name = repo.full_name;
  const runs = yield* completedRuns(github, name, options.runPages);
  const { macWorkflows, known } = yield* probeWorkflows(github, name, runs, options.workflows);
  const history = runs.filter((run) => macWorkflows.has(run.workflow_id));
  const macRuns = history.slice(0, options.runs);
  if (macRuns.length === 0) return yield* new CheckupError({ failure: { reason: "no-macos" } });
  const jobs = yield* jobsOfRuns(github, name, macRuns, known);
  const remaining = yield* github.remaining;
  const source = { access, repository: name };
  const workflowSteps = yield* workflowStepsOfRuns(source, macRuns);
  const onDefaultBranch = yield* defaultBranchWorkflows(source, repo.default_branch, macRuns);
  const data: CheckupData = {
    repository: name,
    isPrivate: repo.private,
    runs: macRuns,
    jobs,
    workflowSteps,
    history,
    onDefaultBranch,
    ...(remaining === undefined ? {} : { rateRemaining: remaining }),
  };
  return data;
});

const withFetch =
  (fetch: typeof globalThis.fetch | undefined) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    fetch === undefined ? effect : Effect.provideService(effect, FetchHttpClient.Fetch, fetch);

// The site's checkup page and the MCP tool call this from plain async code and tell a
// CheckupError apart with instanceof; the promise rejects with the error itself.
export const fetchCheckupData = (input: string, options: FetchOptions): Promise<CheckupData> =>
  checkupData(input, options).pipe(
    Effect.provide(FetchHttpClient.layer),
    withFetch(options.fetch),
    Effect.runPromise,
  );
