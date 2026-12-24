import { createHash } from "node:crypto";
import { basename, join } from "node:path";
import { Effect, Schema } from "effect";
import { readJsonIfPresent } from "@warmbuild/core/files";
import type { DevPaths } from "../dev.ts";
import { writeState } from "../state-file.ts";

const LOG_NAME_HASH_LENGTH = 8;

export const PrewarmProject = Schema.Struct({
  checkout: Schema.String,
  ref: Schema.String,
  command: Schema.Array(Schema.String),
  // launchd starts the daemon with a bare PATH; the command runs with the PATH it was added from.
  path: Schema.String,
  addedAt: Schema.Number,
});
export type PrewarmProject = typeof PrewarmProject.Type;

const ProjectsFile = Schema.Struct({ projects: Schema.Array(PrewarmProject) });

export const prewarmFiles = (paths: DevPaths) => ({
  projects: join(paths.prewarm, "projects.json"),
  results: join(paths.prewarm, "results.json"),
  running: join(paths.prewarm, "running.json"),
  logs: join(paths.prewarm, "logs"),
});

const logName = (checkout: string) => {
  const hash = createHash("sha256").update(checkout).digest("hex");
  return `${basename(checkout)}-${hash.slice(0, LOG_NAME_HASH_LENGTH)}`;
};

export const logPaths = (paths: DevPaths, checkout: string) => {
  const name = logName(checkout);
  const { logs } = prewarmFiles(paths);
  return { current: join(logs, `${name}.log`), previous: join(logs, `${name}.previous.log`) };
};

export const readPrewarmProjects = Effect.fn("readPrewarmProjects")(function* (paths: DevPaths) {
  const file = yield* readJsonIfPresent(prewarmFiles(paths).projects, ProjectsFile);
  return file?.projects ?? [];
});

const writeProjects = (paths: DevPaths, projects: ReadonlyArray<PrewarmProject>) =>
  writeState(prewarmFiles(paths).projects, `${JSON.stringify({ projects }, null, 2)}\n`);

export const saveProject = Effect.fn("saveProject")(function* (
  paths: DevPaths,
  project: PrewarmProject,
) {
  const known = yield* readPrewarmProjects(paths);
  const others = known.filter((entry) => entry.checkout !== project.checkout);
  yield* writeProjects(paths, [...others, project]);
  return others.length < known.length;
});

export const forgetProject = Effect.fn("forgetProject")(function* (
  paths: DevPaths,
  checkout: string,
) {
  const known = yield* readPrewarmProjects(paths);
  const others = known.filter((entry) => entry.checkout !== checkout);
  if (others.length === known.length) return false;
  yield* writeProjects(paths, others);
  return true;
});

export const commandText = (command: ReadonlyArray<string>) =>
  command.map((part) => (/^[\w./:#@=+-]+$/.test(part) ? part : JSON.stringify(part))).join(" ");
