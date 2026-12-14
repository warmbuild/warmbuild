import { Effect, Schema } from "effect";
import { githubEventPath } from "@warmbuild/core/environment-variables";
import { readJsonIfPresent } from "@warmbuild/core/files";
import { forcedOff } from "./plan.ts";

export const workflowEvent = Effect.gen(function* () {
  const path = yield* githubEventPath;
  if (!path) return null;
  const event = yield* readJsonIfPresent(path, Schema.Unknown);
  return event ?? null;
});

export const whyCachingIsOff = Effect.fnUntraced(function* (
  turnedOff: boolean,
  turnedOffReason: string,
) {
  if (turnedOff) return turnedOffReason;
  const event = yield* workflowEvent;
  return forcedOff(event);
});
