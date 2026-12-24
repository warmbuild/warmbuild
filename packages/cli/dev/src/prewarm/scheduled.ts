import { Cause, Clock, Console, Effect } from "effect";
import { IDLE_MS } from "../builds/tracking.ts";
import { readConfig } from "../dev-config.ts";
import type { DevPaths } from "../dev.ts";
import { sweepLocalTier } from "../gc-command.ts";
import { sweepLine } from "@warmbuild/cas/local-tier/gc";
import type { DaemonState } from "../daemon/loop-state.ts";
import { busyReason, readIdleFacts } from "./idle.ts";
import { runningPrewarm } from "./lock.ts";
import { type PrewarmProject, readPrewarmProjects } from "./registry.ts";
import { type PrewarmResults, readPrewarmResults, recordHeldBack } from "./results.ts";
import { type PrewarmOutcome, prewarmProject } from "./run-project.ts";
import { windowOrDefault, windowStartAt } from "./window.ts";

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const checkedSince = (results: PrewarmResults, start: number) => (project: PrewarmProject) =>
  (results.projects[project.checkout]?.checked?.at ?? 0) >= start;

// Each project is looked at once per window: a failed prewarm waits for the next day, and a
// `prewarm run` in between counts.
const nextDueProject = (paths: DevPaths, windowStart: number) =>
  Effect.gen(function* () {
    const projects = yield* readPrewarmProjects(paths);
    const results = yield* readPrewarmResults(paths);
    const checked = checkedSince(results, windowStart);
    return projects.find((project) => !checked(project));
  });

const currentWindowStart = (paths: DevPaths, now: number) =>
  Effect.gen(function* () {
    const config = yield* readConfig(paths);
    return windowStartAt(windowOrDefault(config.prewarmWindow), now);
  });

const reasonToWait = (state: DaemonState, now: number) =>
  Effect.gen(function* () {
    if (!state.enabled) return "the cache is not serving builds yet";
    const other = yield* runningPrewarm(state.paths);
    if (other) return `a prewarm of ${other.checkout} is running`;
    const cacheBusy = now - state.tracker.changedAt <= IDLE_MS;
    const facts = yield* readIdleFacts(cacheBusy);
    return busyReason(facts);
  });

const outcomeLine = (project: PrewarmProject, outcome: PrewarmOutcome) => {
  if (outcome.kind === "up-to-date") {
    return `warmbuild: prewarm ${project.checkout}: ${project.ref} is still ${outcome.sha}`;
  }
  const run = outcome.run;
  const detail = run.message ?? `exit ${run.exitCode}`;
  return `warmbuild: prewarm ${project.checkout}: ${run.outcome} (${detail}), log ${run.log}`;
};

const sweepAfterRun = (paths: DevPaths) =>
  Effect.gen(function* () {
    const summary = yield* sweepLocalTier(paths);
    yield* Console.log(`warmbuild: after prewarm, ${sweepLine(summary)}`);
  });

const prewarmOne = (state: DaemonState, project: PrewarmProject) =>
  Effect.gen(function* () {
    yield* recordHeldBack(state.paths, undefined);
    yield* Console.log(`warmbuild: prewarming ${project.checkout} (${project.ref})`);
    const options = { trigger: "schedule", force: false } as const;
    state.prewarming = true;
    const outcome = yield* prewarmProject(state.paths, project, options).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          state.prewarming = false;
        }),
      ),
    );
    yield* Console.log(outcomeLine(project, outcome));
    if (outcome.kind === "ran" && outcome.run.sha !== null) yield* sweepAfterRun(state.paths);
  });

// One project per call: the next one waits until the Mac is idle again after this build.
export const prewarmWhenDue = (state: DaemonState) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const windowStart = yield* currentWindowStart(state.paths, now);
    if (windowStart === undefined) return;
    const project = yield* nextDueProject(state.paths, windowStart);
    if (!project) return;
    const reason = yield* reasonToWait(state, now);
    if (reason !== undefined) {
      yield* recordHeldBack(state.paths, { at: now, reason });
      return;
    }
    yield* prewarmOne(state, project);
  }).pipe(
    Effect.catchCause((cause) =>
      Console.error(`warmbuild: prewarm: ${messageOf(Cause.squash(cause))}`),
    ),
  );
