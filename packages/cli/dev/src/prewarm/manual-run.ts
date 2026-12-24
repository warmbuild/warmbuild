import { Console, Effect } from "effect";
import { sweepLine } from "@warmbuild/cas/local-tier/gc";
import type { DevPaths } from "../dev.ts";
import { sweepLocalTier } from "../gc-command.ts";
import { xcodebuildCount } from "./idle.ts";
import { PrewarmSetupError } from "./add.ts";
import { type PrewarmProject, readPrewarmProjects } from "./registry.ts";
import { type PrewarmOutcome, prewarmProject } from "./run-project.ts";
import { durationText } from "./lines.ts";

export interface ManualRun {
  readonly force: boolean;
  // Named on the command line; else the current directory's checkout, else every project.
  readonly checkout: string | undefined;
  readonly cwdCheckout: string | undefined;
}

const setupError = (message: string) => new PrewarmSetupError({ message });

const chooseProjects = (projects: ReadonlyArray<PrewarmProject>, request: ManualRun) => {
  const named = request.checkout;
  if (named !== undefined) {
    const project = projects.find((entry) => entry.checkout === named);
    if (!project) return Effect.fail(setupError(`${named} has no prewarm (warmbuild prewarm add)`));
    return Effect.succeed([project]);
  }
  const here = projects.find((entry) => entry.checkout === request.cwdCheckout);
  if (here) return Effect.succeed([here]);
  if (projects.length === 0) {
    return Effect.fail(setupError("nothing to prewarm (warmbuild prewarm add -- <command…>)"));
  }
  return Effect.succeed(projects);
};

// One Xcode build at a time: a prewarm next to another build slows both.
const refuseBesideBuilds = (force: boolean) =>
  Effect.gen(function* () {
    if (force) return;
    const builds = yield* xcodebuildCount;
    if (builds === 0) return;
    const message = `${builds} xcodebuild running: wait for it, or pass --force`;
    return yield* setupError(message);
  });

const outcomeLine = (project: PrewarmProject, outcome: PrewarmOutcome) => {
  if (outcome.kind === "up-to-date") {
    return `warmbuild: ${project.checkout}: already prewarmed at ${outcome.sha} (--force runs it)`;
  }
  const run = outcome.run;
  const took = durationText(run.endedAt - run.startedAt);
  if (run.outcome === "succeeded") return `warmbuild: ${project.checkout}: prewarmed in ${took}`;
  const why = run.message ?? `exit ${run.exitCode}`;
  return `warmbuild: ${project.checkout}: prewarm failed after ${took} (${why}), log ${run.log}`;
};

const failed = (outcome: PrewarmOutcome) =>
  outcome.kind === "ran" && outcome.run.outcome === "failed";

const runOne = (paths: DevPaths, force: boolean) => (project: PrewarmProject) =>
  Effect.gen(function* () {
    yield* Console.log(`warmbuild: prewarming ${project.checkout} (${project.ref})…`);
    const outcome = yield* prewarmProject(paths, project, { trigger: "manual", force });
    yield* Console.log(outcomeLine(project, outcome));
    return outcome;
  });

const sweepAfter = (paths: DevPaths) =>
  Effect.gen(function* () {
    const summary = yield* sweepLocalTier(paths);
    yield* Console.log(`warmbuild: ${sweepLine(summary)}`);
  });

// true when a prewarm failed.
export const runPrewarms = Effect.fn("runPrewarms")(function* (
  paths: DevPaths,
  request: ManualRun,
) {
  const projects = yield* readPrewarmProjects(paths);
  const chosen = yield* chooseProjects(projects, request);
  yield* refuseBesideBuilds(request.force);
  const outcomes = yield* Effect.forEach(chosen, runOne(paths, request.force));
  const ran = outcomes.some((outcome) => outcome.kind === "ran");
  if (ran) yield* sweepAfter(paths);
  return outcomes.some(failed);
});
