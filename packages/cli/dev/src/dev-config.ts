import { Effect, Schema } from "effect";
import { readJsonIfPresent } from "@warmbuild/core/files";
import type { DevPaths } from "./dev.ts";
import { writeState } from "./state-file.ts";

const DevConfigFile = Schema.StructWithRest(
  Schema.Struct({
    autoUpdate: Schema.optional(Schema.Boolean),
    noInclude: Schema.optional(Schema.Array(Schema.String)),
    maxSize: Schema.optional(Schema.String),
    prewarmWindow: Schema.optional(Schema.String),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);
export type DevConfig = typeof DevConfigFile.Type;

export const readConfig = Effect.fn("readConfig")(function* (paths: DevPaths) {
  const stored = yield* readJsonIfPresent(paths.config, DevConfigFile);
  const config: DevConfig = stored ?? {};
  return config;
});

export const updateConfig = Effect.fn("updateConfig")(function* (
  paths: DevPaths,
  change: (config: DevConfig) => DevConfig,
) {
  const config = yield* readConfig(paths);
  yield* writeState(paths.config, `${JSON.stringify(change(config), null, 2)}\n`);
});
