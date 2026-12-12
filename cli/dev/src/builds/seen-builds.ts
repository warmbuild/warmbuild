import { join } from "node:path";
import { Effect, Schema } from "effect";
import { readJsonIfPresent } from "@warmbuild/core/files";
import type { DevPaths } from "../dev.ts";
import { writeState } from "../state-file.ts";

const SeenBuildSchema = Schema.Struct({
  pid: Schema.Number,
  worktree: Schema.optional(Schema.UndefinedOr(Schema.String)),
  project: Schema.optional(Schema.UndefinedOr(Schema.String)),
  derivedData: Schema.optional(Schema.UndefinedOr(Schema.String)),
  xcconfigEnv: Schema.optional(Schema.UndefinedOr(Schema.Boolean)),
  settingsInArgs: Schema.optional(Schema.UndefinedOr(Schema.Boolean)),
  startedAt: Schema.Number,
  endedAt: Schema.optional(Schema.Number),
  // undefined: the worktree has no socket of its own, so whether it asked cannot be told.
  asked: Schema.optional(Schema.UndefinedOr(Schema.Boolean)),
});
export type SeenBuild = typeof SeenBuildSchema.Type;

export const seenBuildsPath = (paths: DevPaths) => join(paths.home, "builds-seen.json");

export const readSeenBuilds = Effect.fn("readSeenBuilds")(function* (paths: DevPaths) {
  const builds = yield* readJsonIfPresent(seenBuildsPath(paths), Schema.Array(SeenBuildSchema));
  return [...(builds ?? [])];
});

export const writeSeenBuilds = (paths: DevPaths, builds: ReadonlyArray<SeenBuild>) =>
  writeState(seenBuildsPath(paths), JSON.stringify(builds));
