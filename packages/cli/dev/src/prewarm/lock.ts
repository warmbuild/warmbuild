import { Effect, Schema } from "effect";
import { readJsonIfPresent, removeIfPresent } from "@warmbuild/core/files";
import { isAlive } from "@warmbuild/core/process/signals";
import type { DevPaths } from "../dev.ts";
import { writeState } from "../state-file.ts";
import { prewarmFiles } from "./registry.ts";

const RunningPrewarm = Schema.Struct({
  pid: Schema.Number,
  checkout: Schema.String,
  startedAt: Schema.Number,
});
export type RunningPrewarm = typeof RunningPrewarm.Type;

export class PrewarmBusy extends Schema.TaggedError<PrewarmBusy>()("PrewarmBusy", {
  message: Schema.String,
}) {}

// A lock whose process is gone (a crash, a reboot) is stale and does not count.
export const runningPrewarm = Effect.fn("runningPrewarm")(function* (paths: DevPaths) {
  const running = yield* readJsonIfPresent(prewarmFiles(paths).running, RunningPrewarm);
  if (!running) return undefined;
  const alive = yield* isAlive(running.pid);
  return alive ? running : undefined;
});

const takeLock = (paths: DevPaths, running: RunningPrewarm) =>
  Effect.gen(function* () {
    const other = yield* runningPrewarm(paths);
    if (other) {
      const message = `a prewarm of ${other.checkout} is running (pid ${other.pid})`;
      return yield* new PrewarmBusy({ message });
    }
    yield* writeState(prewarmFiles(paths).running, JSON.stringify(running));
  });

export const holdingLock = <A, E, R>(
  paths: DevPaths,
  running: RunningPrewarm,
  run: Effect.Effect<A, E, R>,
) =>
  Effect.acquireUseRelease(
    takeLock(paths, running),
    () => run,
    () => removeIfPresent(prewarmFiles(paths).running),
  );
