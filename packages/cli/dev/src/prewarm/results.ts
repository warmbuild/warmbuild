import { Effect, Schema } from "effect";
import { readJsonIfPresent } from "@warmbuild/core/files";
import type { DevPaths } from "../dev.ts";
import { writeState } from "../state-file.ts";
import { prewarmFiles } from "./registry.ts";

export const PrewarmRun = Schema.Struct({
  trigger: Schema.Literals(["schedule", "manual"]),
  startedAt: Schema.Number,
  endedAt: Schema.Number,
  ref: Schema.String,
  sha: Schema.NullOr(Schema.String),
  outcome: Schema.Literals(["succeeded", "failed"]),
  exitCode: Schema.NullOr(Schema.Number),
  // Why it failed before or around the command: the ref did not resolve, it timed out.
  message: Schema.NullOr(Schema.String),
  log: Schema.String,
});
export type PrewarmRun = typeof PrewarmRun.Type;

export const PrewarmCheck = Schema.Struct({
  at: Schema.Number,
  sha: Schema.NullOr(Schema.String),
  upToDate: Schema.Boolean,
});
export type PrewarmCheck = typeof PrewarmCheck.Type;

const ProjectResult = Schema.Struct({
  lastRun: Schema.optional(PrewarmRun),
  lastSuccess: Schema.optional(Schema.Struct({ sha: Schema.String, endedAt: Schema.Number })),
  checked: Schema.optional(PrewarmCheck),
});
export type ProjectResult = typeof ProjectResult.Type;

export const HeldBack = Schema.Struct({ at: Schema.Number, reason: Schema.String });
export type HeldBack = typeof HeldBack.Type;

const ResultsFile = Schema.Struct({
  projects: Schema.Record(Schema.String, ProjectResult),
  heldBack: Schema.optional(HeldBack),
});
export type PrewarmResults = typeof ResultsFile.Type;

const emptyResults: PrewarmResults = { projects: {} };

export const readPrewarmResults = Effect.fn("readPrewarmResults")(function* (paths: DevPaths) {
  const stored = yield* readJsonIfPresent(prewarmFiles(paths).results, ResultsFile);
  return stored ?? emptyResults;
});

const writeResults = (paths: DevPaths, results: PrewarmResults) =>
  writeState(prewarmFiles(paths).results, `${JSON.stringify(results, null, 2)}\n`);

export const updateProjectResult = Effect.fn("updateProjectResult")(function* (
  paths: DevPaths,
  checkout: string,
  change: (result: ProjectResult) => ProjectResult,
) {
  const results = yield* readPrewarmResults(paths);
  const current = results.projects[checkout] ?? {};
  const projects = { ...results.projects, [checkout]: change(current) };
  yield* writeResults(paths, { ...results, projects });
});

export const recordHeldBack = Effect.fn("recordHeldBack")(function* (
  paths: DevPaths,
  heldBack: HeldBack | undefined,
) {
  const { heldBack: _previous, ...results } = yield* readPrewarmResults(paths);
  yield* writeResults(paths, heldBack ? { ...results, heldBack } : results);
});

export const withRun =
  (run: PrewarmRun) =>
  (result: ProjectResult): ProjectResult => {
    const checked: PrewarmCheck = { at: run.startedAt, sha: run.sha, upToDate: false };
    const succeeded = run.outcome === "succeeded" && run.sha !== null;
    const lastSuccess = succeeded ? { sha: run.sha, endedAt: run.endedAt } : result.lastSuccess;
    return { ...result, lastRun: run, checked, ...(lastSuccess ? { lastSuccess } : {}) };
  };

export const withCheck =
  (check: PrewarmCheck) =>
  (result: ProjectResult): ProjectResult => ({
    ...result,
    checked: check,
  });
