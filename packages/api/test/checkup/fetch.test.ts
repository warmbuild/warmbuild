import { describe, expect, it } from "@effect/vitest";
import {
  CheckupError,
  type CheckupFailure,
  fetchCheckupData,
  parseRepository,
} from "../../src/checkup/fetch.ts";

const API = "https://api.github.com";

interface FakeRun {
  readonly id: number;
  readonly workflow: number;
  readonly mac: boolean;
  readonly conclusion?: string;
}

const runJson = (run: FakeRun) => ({
  id: run.id,
  name: `workflow ${run.workflow}`,
  path: `.github/workflows/w${run.workflow}.yml`,
  workflow_id: run.workflow,
  event: "push",
  conclusion: run.conclusion ?? "success",
  run_attempt: 1,
  created_at: new Date(Date.UTC(2026, 10, 1) + run.id * 3_600_000).toISOString(),
  head_sha: "abc",
});

const jobJson = (run: FakeRun) => ({
  id: run.id * 10,
  run_id: run.id,
  name: "job",
  labels: [run.mac ? "macos-26" : "ubuntu-latest"],
  conclusion: "success",
  started_at: "2026-11-01T00:00:00Z",
  completed_at: "2026-11-01T00:10:00Z",
  steps: [],
});

const json = (
  body: unknown,
  status = 200,
  headers: Record<string, string> = { "x-ratelimit-remaining": "40" },
) => new Response(JSON.stringify(body), { status, headers });

const RAW = "https://raw.githubusercontent.com";

const urlOf = (input: string | URL | Request) =>
  input instanceof Request ? input.url : input.toString();

const MAIN_FILES: Readonly<Record<string, string>> = {
  ".github/workflows/w1.yml":
    "jobs:\n  build:\n    runs-on: macos-26\n    steps:\n" +
    "      - uses: actions/checkout@v5\n      - uses: ./.github/actions/build\n",
  ".github/actions/build/action.yml":
    "runs:\n  using: composite\n  steps:\n    - run: xcodebuild build\n      shell: bash\n",
};

const fakeGitHub = (runs: ReadonlyArray<FakeRun>) => {
  const paths: Array<string> = [];
  const raw: Array<string> = [];
  const fetch = async (input: string | URL | Request) => {
    const url = urlOf(input);
    if (url.startsWith(`${RAW}/acme/app/main/`)) {
      const file = url.slice(`${RAW}/acme/app/main/`.length);
      raw.push(file);
      const text = MAIN_FILES[file];
      return text === undefined ? new Response("", { status: 404 }) : new Response(text);
    }
    if (!url.startsWith(API)) return new Response("jobs:\n  build:\n    steps: []\n");
    const path = url.slice(API.length);
    paths.push(path);
    if (path === "/repos/acme/app") {
      return json({ full_name: "acme/app", private: false, default_branch: "main" });
    }
    if (path.includes("/actions/runs?")) return json({ workflow_runs: runs.map(runJson) });
    const id = Number(path.match(/runs\/(\d+)\/jobs/)?.[1]);
    const run = runs.find((candidate) => candidate.id === id);
    return run ? json({ jobs: [jobJson(run)] }) : json({}, 404);
  };
  return { fetch: fetch as typeof globalThis.fetch, paths, raw };
};

const options = { runs: 30, workflows: 10, runPages: 1 };

const failureOf = async (promise: Promise<unknown>): Promise<CheckupFailure | undefined> => {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return error instanceof CheckupError ? error.failure : undefined;
  }
};

describe("parseRepository", () => {
  it("takes a name, a path or a GitHub URL", () => {
    expect(parseRepository("acme/app")).toBe("acme/app");
    expect(parseRepository(" https://github.com/acme/app.git ")).toBe("acme/app");
    expect(parseRepository("github.com/acme/app/actions")).toBe("acme/app");
    expect(parseRepository("https://github.com/acme/app/actions")).toBe("acme/app");
    expect(parseRepository("not a repo")).toBeUndefined();
  });
});

describe("fetchCheckupData", () => {
  it("keeps only the macOS workflows' runs, and asks for each run's jobs once", async () => {
    const runs = [
      { id: 9, workflow: 1, mac: true },
      { id: 8, workflow: 2, mac: false },
      { id: 7, workflow: 1, mac: true, conclusion: "action_required" },
      { id: 6, workflow: 1, mac: true },
      { id: 5, workflow: 2, mac: false },
    ];
    const github = fakeGitHub(runs);
    const data = await fetchCheckupData("acme/app", { ...options, fetch: github.fetch });
    expect(data.runs.map((run) => run.id)).toEqual([9, 6]);
    expect(data.workflowSteps[".github/workflows/w1.yml"]).toEqual([]);
    const jobRequests = github.paths.filter((path) => path.includes("/jobs"));
    expect(jobRequests).toHaveLength(new Set(jobRequests).size);
    expect(github.paths).toHaveLength(5);
    expect(data.rateRemaining).toBe(40);
  });

  it("reads the default branch's macOS workflows and local actions outside the API", async () => {
    const github = fakeGitHub([{ id: 2, workflow: 1, mac: true }]);
    const data = await fetchCheckupData("acme/app", { ...options, fetch: github.fetch });
    expect(data.onDefaultBranch.branch).toBe("main");
    expect(data.onDefaultBranch.workflows.map((file) => file.path)).toEqual([
      ".github/workflows/w1.yml",
    ]);
    expect(data.onDefaultBranch.actions.map((file) => file.path)).toEqual([
      "./.github/actions/build",
    ]);
    expect(github.raw).toContain(".github/actions/build/action.yml");
    expect(github.paths.some((path) => path.includes("/contents/"))).toBe(false);
  });

  it("stays within the unauthenticated limit for 30 runs", async () => {
    const runs = Array.from({ length: 100 }, (_, index) => ({
      id: 1000 - index,
      workflow: (index % 12) + 1,
      mac: index % 12 < 4,
    }));
    const github = fakeGitHub(runs);
    await fetchCheckupData("acme/app", { ...options, fetch: github.fetch });
    expect(github.paths.length).toBeLessThanOrEqual(60);
  });

  it("says when no workflow runs on macOS", async () => {
    const github = fakeGitHub([{ id: 1, workflow: 1, mac: false }]);
    const failure = await failureOf(
      fetchCheckupData("acme/app", { ...options, fetch: github.fetch }),
    );
    expect(failure).toEqual({ reason: "no-macos" });
  });

  it("says when GitHub's hourly limit is used up, and when it resets", async () => {
    const reset = Date.UTC(2026, 10, 23, 12) / 1000;
    const fetch = (async () =>
      json({ message: "API rate limit exceeded" }, 403, {
        "x-ratelimit-remaining": "0",
        "x-ratelimit-reset": `${reset}`,
      })) as typeof globalThis.fetch;
    const failure = await failureOf(fetchCheckupData("acme/app", { ...options, fetch }));
    expect(failure).toEqual({ reason: "rate-limited", resetAt: "2026-11-23T12:00:00.000Z" });
  });

  it("asks again once when GitHub answers with a server error", async () => {
    const github = fakeGitHub([{ id: 3, workflow: 1, mac: true }]);
    let answered = 0;
    const flaky = (async (input: string | URL | Request) => {
      const isRepository = urlOf(input) === `${API}/repos/acme/app`;
      if (isRepository) answered += 1;
      if (isRepository && answered === 1) return json({}, 502);
      return github.fetch(input);
    }) as typeof globalThis.fetch;
    const data = await fetchCheckupData("acme/app", { ...options, fetch: flaky });
    expect(answered).toBe(2);
    expect(data.repository).toBe("acme/app");
  });

  it("reads a workflow file that cannot be fetched as missing", async () => {
    const github = fakeGitHub([{ id: 4, workflow: 1, mac: true }]);
    const offline = (async (input: string | URL | Request) => {
      if (urlOf(input).startsWith(RAW)) throw new TypeError("network down");
      return github.fetch(input);
    }) as typeof globalThis.fetch;
    const data = await fetchCheckupData("acme/app", { ...options, fetch: offline });
    expect(data.onDefaultBranch.workflows).toEqual([]);
    expect(data.onDefaultBranch.missing).toEqual([".github/workflows/w1.yml"]);
  });

  it("tells a missing repository from a malformed name", async () => {
    const fetch = (async () => json({}, 404)) as typeof globalThis.fetch;
    expect(await failureOf(fetchCheckupData("acme/gone", { ...options, fetch }))).toEqual({
      reason: "not-found",
    });
    expect(await failureOf(fetchCheckupData("nope", { ...options, fetch }))).toEqual({
      reason: "invalid",
    });
  });
});
