import { Effect, Schema } from "effect";
import { githubEventPath } from "@warmbuild/core/environment-variables";
import { readJsonIfPresent } from "@warmbuild/core/files";

export const workflowEvent = Effect.gen(function* () {
  const path = yield* githubEventPath;
  if (!path) return null;
  return (yield* readJsonIfPresent(path, Schema.Unknown)) ?? null;
});
