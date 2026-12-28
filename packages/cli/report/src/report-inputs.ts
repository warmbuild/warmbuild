import {
  type CiReport,
  MAX_SELECTION_IDS,
  type TestCacheTarget,
  type TestRun,
} from "@warmbuild/api/ci-report/ci-report";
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
import { STEP_CONFIGURATION, STEP_PLAN_VERSION, StepPlan } from "@warmbuild/testcache/step/plan";

const FIELD_CHARS = 300;
const MAX_SELECTION_TARGETS = 500;
const MAX_TEST_CACHE_TARGETS = 200;
const MAX_MERGED = 100;

const field = (value: string | undefined) => (value ?? "").slice(0, FIELD_CHARS);

const pullRequestOf = (ref: string | undefined) => {
  const number = /^refs\/pull\/(\d+)\//.exec(ref ?? "")?.[1];
  return number ? Number(number) : null;
};

const runnerDescription = Effect.gen(function* () {
  const environment = yield* runnerEnvironment;
  const os = yield* runnerOs;
  const arch = yield* runnerArch;
  const image = yield* imageVersion;
  const parts = [environment, os, arch, image];
  return parts.filter(Boolean).join(" ").slice(0, FIELD_CHARS);
});

export const jobOf = Effect.fn("jobOf")(function* (xcode: string) {
  const ref = yield* githubRef;
  const runner = yield* runnerDescription;
  const workflow = yield* githubWorkflow;
  const jobName = yield* githubJob;
  const runId = yield* githubRunId;
  const runAttempt = yield* githubRunAttempt;
  const sha = yield* githubSha;
  const event = yield* githubEventName;
  const job: CiReport["job"] = {
    workflow: field(workflow),
    job: field(jobName),
    runId: runId ?? "",
    runAttempt: Number(runAttempt ?? 1) || 1,
    sha: sha ?? "",
    ref: ref ?? "",
    event: event ?? "",
    pr: pullRequestOf(ref),
    runner,
    xcode: xcode.slice(0, FIELD_CHARS),
  };
  return job;
});

const SelectionFile = Schema.Struct({
  all: Schema.Boolean,
  reason: Schema.String,
  base: Schema.NullOr(Schema.String),
  baseline: Schema.optional(Schema.NullOr(Schema.String)),
  changed: Schema.Number,
  selectedTests: Schema.Number,
  totalTests: Schema.Number,
  ids: Schema.Array(Schema.String),
  targets: Schema.Array(Schema.String),
});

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

type PlannedTarget = Plan["targets"][number];
type TargetBase = Pick<TestCacheTarget, "target" | "configuration" | "key">;

const reusedTarget = (
  base: TargetBase,
  reused: NonNullable<PlannedTarget["reused"]>,
): TestCacheTarget => {
  const { key: _key, target: _target, ...from } = reused;
  return { ...base, status: "reused", tests: reused.tests, durationMs: reused.durationMs, from };
};

type BundleRun = NonNullable<TestRun["bundles"]>[number];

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

const stepStatus = (step: StepPlan): TestCacheTarget["status"] => {
  if (step.status === "planned") return "unread";
  return step.status;
};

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

export const stepCacheOf = Effect.fn("stepCacheOf")(function* (directory: string | undefined) {
  if (!directory) return [];
  const plans = yield* stepPlansIn(directory);
  return plans.map(stepCacheTarget);
});

export const withSteps = (
  testCache: CiReport["testCache"] | null,
  steps: ReadonlyArray<TestCacheTarget>,
): CiReport["testCache"] | null => {
  if (steps.length === 0) return testCache ?? null;
  const targets = [...(testCache?.targets ?? []), ...steps].slice(0, MAX_TEST_CACHE_TARGETS);
  return { off: testCache?.off ?? null, targets };
};

const PushEvent = Schema.Struct({
  commits: Schema.optional(
    Schema.Array(Schema.Struct({ message: Schema.optional(Schema.String) })),
  ),
});

const mergedPullRequest = (message: string | undefined) => {
  const title = (message ?? "").split("\n")[0]!;
  const match = /^Merge pull request #(\d+)/.exec(title) ?? /\(#(\d+)\)\s*$/.exec(title);
  return match ? [Number(match[1])] : [];
};

export const mergedOf = Effect.fn("mergedOf")(function* () {
  const eventPath = yield* githubEventPath;
  const eventName = yield* githubEventName;
  if (eventName !== "push" || !eventPath) return [];
  const event = yield* readJsonIfPresent(eventPath, PushEvent);
  const numbers = (event?.commits ?? []).flatMap((commit) => mergedPullRequest(commit.message));
  return [...new Set(numbers)].slice(0, MAX_MERGED);
});

const RepositoryEvent = Schema.Struct({
  repository: Schema.optional(Schema.Struct({ default_branch: Schema.optional(Schema.String) })),
});

export const defaultBranchOf = Effect.fn("defaultBranchOf")(function* () {
  const eventPath = yield* githubEventPath;
  if (!eventPath) return undefined;
  const event = yield* readJsonIfPresent(eventPath, RepositoryEvent);
  return event?.repository?.default_branch || undefined;
});

const Counters = Schema.Record(Schema.String, Schema.Number);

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
