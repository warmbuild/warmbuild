import {
  type CiReport,
  MAX_SELECTION_IDS,
  type TestCacheTarget,
  type TestRun,
} from "@warmbuild/api/CiReport";
import { Array as Arr, Effect, FileSystem, Order, Path, Schema } from "effect";
import {
  githubEventName,
  githubEventPath,
  githubJob,
  githubRef,
  githubRunAttempt,
  githubRunId,
  githubSha,
  githubWorkflow,
  imageVersion,
  runnerArch,
  runnerEnvironment,
  runnerOs,
} from "@warmbuild/core/environment-variables";
import { readJsonIfPresent } from "@warmbuild/core/files";
import { Plan, PLAN_VERSION } from "@warmbuild/testcache/plan";
import { STEP_CONFIGURATION, STEP_PLAN_VERSION, StepPlan } from "@warmbuild/testcache/step-plan";

// What a CI report says about its job beyond Xcode's files: the job itself (from GitHub's
// environment), and what the Action's main step left for the post step: the test selection, the
// test-cache plan and the cache server's counters.

// Report fields hold 300 characters.
const FIELD_CHARS = 300;
const MAX_SELECTION_TARGETS = 500;
const MAX_TEST_CACHE_TARGETS = 200;
const MAX_MERGED = 100;

const field = (value: string | undefined) => (value ?? "").slice(0, FIELD_CHARS);

const pullRequestOf = (ref: string | undefined) => {
  const number = /^refs\/pull\/(\d+)\//.exec(ref ?? "")?.[1];
  return number ? Number(number) : null;
};

export const jobOf = Effect.fn("jobOf")(function* (xcode: string) {
  const ref = yield* githubRef;
  const runner = [
    yield* runnerEnvironment,
    yield* runnerOs,
    yield* runnerArch,
    yield* imageVersion,
  ];
  const job: CiReport["job"] = {
    workflow: field(yield* githubWorkflow),
    job: field(yield* githubJob),
    runId: (yield* githubRunId) ?? "",
    runAttempt: Number((yield* githubRunAttempt) ?? 1) || 1,
    sha: (yield* githubSha) ?? "",
    ref: ref ?? "",
    event: (yield* githubEventName) ?? "",
    pr: pullRequestOf(ref),
    runner: runner.filter(Boolean).join(" ").slice(0, FIELD_CHARS),
    xcode: xcode.slice(0, FIELD_CHARS),
  };
  return job;
});

// `warmbuild tests --out`, before the report's limits apply.
const SelectionFile = Schema.Struct({
  all: Schema.Boolean,
  reason: Schema.String,
  base: Schema.NullOr(Schema.String),
  changed: Schema.Number,
  selectedTests: Schema.Number,
  totalTests: Schema.Number,
  ids: Schema.Array(Schema.String),
  targets: Schema.Array(Schema.String),
});

// The selection the Action's main step made, when it made one.
export const selectionOf = Effect.fn("selectionOf")(function* (file: string | undefined) {
  if (!file) return null;
  const selection = yield* readJsonIfPresent(file, SelectionFile);
  if (!selection) return null;
  const limited: NonNullable<CiReport["selection"]> = {
    ...selection,
    reason: selection.reason.slice(0, FIELD_CHARS),
    ids: selection.ids.slice(0, MAX_SELECTION_IDS),
    targets: selection.targets.slice(0, MAX_SELECTION_TARGETS),
  };
  return limited;
});

// ---- The test-result cache

type PlannedTarget = Plan["targets"][number];
// What every target's entry has, whatever happened to it.
type TargetBase = Pick<TestCacheTarget, "target" | "configuration" | "key">;

const reusedTarget = (
  base: TargetBase,
  reused: NonNullable<PlannedTarget["reused"]>,
): TestCacheTarget => {
  const { key: _key, target: _target, ...from } = reused;
  return { ...base, status: "reused", tests: reused.tests, durationMs: reused.durationMs, from };
};

type BundleRun = NonNullable<TestRun["bundles"]>[number];

// Ran whole, with tests that passed and none that failed or flaked.
const passedWhole = (run: BundleRun) =>
  run.failed === 0 && run.flaky === 0 && run.passed > 0 && run.passed + run.skipped === run.total;

const ranTarget = (
  planned: PlannedTarget,
  base: TargetBase,
  testsAfter: ReadonlyArray<TestRun>,
): TestCacheTarget => {
  const runs = testsAfter.flatMap((run) =>
    (run.bundles ?? []).filter((bundle) => bundle.name === planned.bundle),
  );
  const tests = runs.reduce((most, run) => Math.max(most, run.total), 0);
  const durationMs = runs.reduce((total, run) => total + run.ms, 0);
  if (planned.scope === "partial") {
    return { ...base, status: "partial", tests, durationMs, from: null };
  }
  if (runs.length === 0) return { ...base, status: "unread", tests: 0, durationMs: 0, from: null };
  const status = runs.every(passedWhole) ? "passed" : "failed";
  return { ...base, status, tests, durationMs, from: null };
};

const testCacheTarget = (planned: PlannedTarget, testsAfter: ReadonlyArray<TestRun>) => {
  const base: TargetBase = {
    target: planned.target.slice(0, FIELD_CHARS),
    configuration: planned.configuration.slice(0, FIELD_CHARS),
    key: planned.key,
  };
  if (planned.reused) return reusedTarget(base, planned.reused);
  return ranTarget(planned, base, testsAfter);
};

// What the test-result cache did with each planned target, from the plan (`warmbuild test-cache
// plan --out`) and the test runs that started after it. A target counts as passed only when it ran
// whole in every result bundle that has it.
export const testCacheOf = Effect.fn("testCacheOf")(function* (
  file: string | undefined,
  tests: ReadonlyArray<TestRun>,
) {
  if (!file) return null;
  const plan = yield* readJsonIfPresent(file, Plan);
  if (!plan || plan.version !== PLAN_VERSION) return null;
  const testsAfter = tests.filter((run) => run.startedAt >= plan.createdAt);
  const testCache: CiReport["testCache"] = {
    off: plan.off ? plan.off.slice(0, FIELD_CHARS) : null,
    targets: plan.targets
      .slice(0, MAX_TEST_CACHE_TARGETS)
      .map((planned) => testCacheTarget(planned, testsAfter)),
  };
  return testCache;
});

// ---- Cached steps

const stepStatus = (step: StepPlan): TestCacheTarget["status"] => {
  if (step.status === "planned") return "unread";
  return step.status;
};

// A cached step as a test-cache entry: reused with the run it came from, else how it ended.
export const stepCacheTarget = (step: StepPlan): TestCacheTarget => {
  const base: TargetBase = {
    target: step.name.slice(0, FIELD_CHARS),
    configuration: STEP_CONFIGURATION,
    key: step.key,
  };
  if (step.reused) return reusedTarget(base, step.reused);
  return { ...base, status: stepStatus(step), tests: 0, durationMs: step.durationMs, from: null };
};

const readStepPlan = (file: string) =>
  Effect.map(readJsonIfPresent(file, StepPlan), (step) =>
    step && step.version === STEP_PLAN_VERSION ? [step] : [],
  );

const byCreation = Order.mapInput(Order.Number, (step: StepPlan) => step.createdAt);

// The plans the step-cache step left in its directory, oldest first.
const stepPlansIn = (directory: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    const names = yield* fileSystem.readDirectory(directory).pipe(Effect.orElseSucceed(() => []));
    const files = names
      .filter((name) => name.endsWith(".json"))
      .map((name) => paths.join(directory, name));
    const plans = yield* Effect.forEach(files, readStepPlan);
    return Arr.sort(plans.flat(), byCreation);
  });

// What the step cache did with each cached step of the job (WARMBUILD_STEP_CACHE).
export const stepCacheOf = Effect.fn("stepCacheOf")(function* (directory: string | undefined) {
  if (!directory) return [];
  return (yield* stepPlansIn(directory)).map(stepCacheTarget);
});

// The test targets and the cached steps in one entry; null when there is neither.
export const withSteps = (
  testCache: CiReport["testCache"] | null,
  steps: ReadonlyArray<TestCacheTarget>,
): CiReport["testCache"] | null => {
  if (steps.length === 0) return testCache ?? null;
  const targets = [...(testCache?.targets ?? []), ...steps].slice(0, MAX_TEST_CACHE_TARGETS);
  return { off: testCache?.off ?? null, targets };
};

// ---- Pull requests a push merged

const PushEvent = Schema.Struct({
  commits: Schema.optional(
    Schema.Array(Schema.Struct({ message: Schema.optional(Schema.String) })),
  ),
});

// "Title (#12)" from a squash merge, "Merge pull request #12" from a merge commit.
const mergedPullRequest = (message: string | undefined) => {
  const title = (message ?? "").split("\n")[0]!;
  const match = /^Merge pull request #(\d+)/.exec(title) ?? /\(#(\d+)\)\s*$/.exec(title);
  return match ? [Number(match[1])] : [];
};

// Pull request numbers in a push's commit messages.
export const mergedOf = Effect.fn("mergedOf")(function* () {
  const eventPath = yield* githubEventPath;
  if ((yield* githubEventName) !== "push" || !eventPath) return [];
  const event = yield* readJsonIfPresent(eventPath, PushEvent);
  const numbers = (event?.commits ?? []).flatMap((commit) => mergedPullRequest(commit.message));
  return [...new Set(numbers)].slice(0, MAX_MERGED);
});

// ---- The repository's default branch

const RepositoryEvent = Schema.Struct({
  repository: Schema.optional(
    Schema.Struct({ default_branch: Schema.optional(Schema.String) }),
  ),
});

// The default branch, from the event payload: push and pull request events carry it.
export const defaultBranchOf = Effect.fn("defaultBranchOf")(function* () {
  const eventPath = yield* githubEventPath;
  if (!eventPath) return undefined;
  const event = yield* readJsonIfPresent(eventPath, RepositoryEvent);
  return event?.repository?.default_branch || undefined;
});

// ---- The cache server's counters

const Counters = Schema.Record(Schema.String, Schema.Number);

// Hits from any layer (this runner, the remote cache, the bundled warm-up) count alike.
export const cacheOf = Effect.fn("cacheOf")(function* (statsFile: string | undefined) {
  if (!statsFile) return null;
  const counters = yield* readJsonIfPresent(statsFile, Counters);
  if (!counters) return null;
  const count = (name: string) => counters[name] ?? 0;
  const cache: CiReport["cache"] = {
    hits: count("kvLocalHits") + count("kvRemoteHits"),
    misses: count("kvMisses"),
    bytesDown: count("bytesDown"),
    bytesUp: count("bytesUp"),
  };
  return cache;
});
