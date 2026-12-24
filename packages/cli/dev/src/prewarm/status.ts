import { Clock, Effect, Schema } from "effect";
import { readConfig } from "../dev-config.ts";
import type { DevPaths } from "../dev.ts";
import { runningPrewarm } from "./lock.ts";
import { logPaths, PrewarmProject, readPrewarmProjects } from "./registry.ts";
import { HeldBack, PrewarmCheck, PrewarmRun, readPrewarmResults } from "./results.ts";
import { nextWindowStart, windowOrDefault, windowStartAt, windowText } from "./window.ts";

const ProjectStatus = Schema.Struct({
  ...PrewarmProject.fields,
  log: Schema.String,
  lastRun: Schema.NullOr(PrewarmRun),
  lastSuccess: Schema.NullOr(Schema.Struct({ sha: Schema.String, endedAt: Schema.Number })),
  checked: Schema.NullOr(PrewarmCheck),
});
export type PrewarmProjectStatus = typeof ProjectStatus.Type;

export const PrewarmStatus = Schema.Struct({
  window: Schema.String,
  inWindow: Schema.Boolean,
  nextWindowAt: Schema.Number,
  heldBack: Schema.NullOr(HeldBack),
  running: Schema.NullOr(
    Schema.Struct({ pid: Schema.Number, checkout: Schema.String, startedAt: Schema.Number }),
  ),
  projects: Schema.Array(ProjectStatus),
});
export type PrewarmStatus = typeof PrewarmStatus.Type;

// null when no project is registered.
export const prewarmStatus = Effect.fn("prewarmStatus")(function* (paths: DevPaths) {
  const projects = yield* readPrewarmProjects(paths);
  if (projects.length === 0) return null;
  const now = yield* Clock.currentTimeMillis;
  const config = yield* readConfig(paths);
  const window = windowOrDefault(config.prewarmWindow);
  const windowStart = windowStartAt(window, now);
  const results = yield* readPrewarmResults(paths);
  const running = yield* runningPrewarm(paths);
  const heldBack = results.heldBack;
  const status: PrewarmStatus = {
    window: windowText(window),
    inWindow: windowStart !== undefined,
    nextWindowAt: nextWindowStart(window, now),
    heldBack: heldBack && windowStart !== undefined && heldBack.at >= windowStart ? heldBack : null,
    running: running ?? null,
    projects: projects.map((project) => {
      const result = results.projects[project.checkout] ?? {};
      return {
        ...project,
        log: logPaths(paths, project.checkout).current,
        lastRun: result.lastRun ?? null,
        lastSuccess: result.lastSuccess ?? null,
        checked: result.checked ?? null,
      };
    }),
  };
  return status;
});
