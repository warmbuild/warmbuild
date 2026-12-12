import { isSeq } from "yaml";
import { buildingOf, type Context } from "./workflow-context.ts";
import { permissionsFor } from "./workflow-permissions.ts";
import type { JobPlan, JobStatus } from "./workflow-setup.ts";
import { stepEdit, stepNotes } from "./workflow-step-insert.ts";
import { buildsWithXcode, isBuildStep, isWarmbuildStep, runnerOf } from "./workflow-steps.ts";
import type { Edit } from "./workflow-text-edits.ts";
import { anchorOf, stepsOf, stringOf, valueOf, type Job } from "./workflow-yaml.ts";

const LOCAL_WORKFLOW = /^\.\/(\.github\/workflows\/[^@]+)$/;
const REMOTE_WORKFLOW = /^[^./][^/]*\/[^/]+\/\.github\/workflows\/.+@/;

export interface JobOutcome {
  readonly plan: JobPlan;
  readonly edits: ReadonlyArray<Edit>;
}

const outcome = (
  job: Job,
  status: JobStatus,
  notes: ReadonlyArray<string>,
  edits: ReadonlyArray<Edit> = [],
): JobOutcome => ({
  plan: { job: job.id, status, notes },
  edits,
});

const runsOnAnchor = (job: Job) => anchorOf(job.map, "runs-on");

const planSetUpJob = (job: Job, context: Context): JobOutcome => {
  const steps = stepsOf(job);
  const firstBuild = steps.findIndex((step) => isBuildStep(step, buildingOf(context)));
  const late = steps.findIndex(isWarmbuildStep) > firstBuild;
  const permissions = permissionsFor(job, runsOnAnchor(job), context);
  const lateNote = late
    ? ["The Warmbuild step comes after the first build step; move it before."]
    : [];
  return outcome(job, "set-up", [...lateNote, ...permissions.notes], permissions.edits);
};

const hasBlockSteps = (job: Job) => {
  const steps = valueOf(job.map, "steps");
  return isSeq(steps) && !steps.flow;
};

const planBuildJob = (job: Job, context: Context): JobOutcome => {
  if (stepsOf(job).some(isWarmbuildStep)) return planSetUpJob(job, context);
  if (!hasBlockSteps(job)) {
    return outcome(job, "manual", ["Its steps are written in flow style; add the step by hand."]);
  }
  const permissions = permissionsFor(job, runsOnAnchor(job), context);
  const runner =
    runnerOf(job) === "unknown"
      ? ["`runs-on` is an expression; the plan takes it for a Mac because the job runs xcodebuild."]
      : [];
  const notes = [...stepNotes(job), ...runner, ...permissions.notes];
  return outcome(job, permissions.manual ? "manual" : "add", notes, [
    stepEdit(job, context),
    ...permissions.edits,
  ]);
};

const planCallerJob = (job: Job, uses: string, context: Context): JobOutcome | undefined => {
  if (REMOTE_WORKFLOW.test(uses)) {
    return outcome(job, "remote-call", [
      `It calls \`${uses}\`: if that workflow builds with Xcode, add the Action there.`,
    ]);
  }
  const local = LOCAL_WORKFLOW.exec(uses)?.[1];
  if (local === undefined || !context.xcodeCallees.has(local)) return undefined;
  const permissions = permissionsFor(job, anchorOf(job.map, "uses"), context);
  const notes = [
    `\`${local}\` builds with Xcode; a called workflow gets only the permissions its caller grants.`,
  ];
  return outcome(
    job,
    permissions.manual ? "manual" : "calls",
    [...notes, ...permissions.notes],
    permissions.edits,
  );
};

export const planJob = (job: Job, context: Context): JobOutcome | undefined => {
  const uses = stringOf(valueOf(job.map, "uses"));
  if (uses !== undefined) return planCallerJob(job, uses, context);
  return buildsWithXcode(job, buildingOf(context)) ? planBuildJob(job, context) : undefined;
};
