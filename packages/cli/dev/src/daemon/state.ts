import { Effect, Schema } from "effect";
import { readJsonIfPresent, readTextIfPresent } from "@warmbuild/core/files";
import { isAlive } from "@warmbuild/core/process/signals";
import type { DevPaths } from "../dev.ts";
import { xcconfigEnabled } from "../dev-xcconfig.ts";
import { programHash } from "../program-install.ts";
import { writeState } from "../state-file.ts";

const RunningFile = Schema.Struct({ bundle: Schema.optional(Schema.String) });

export const readRunningHash = Effect.fn("readRunningHash")(function* (paths: DevPaths) {
  const running = yield* readJsonIfPresent(paths.running, RunningFile);
  return running?.bundle ?? "";
});

export const writeRunningHash = (paths: DevPaths, hash: string) =>
  writeState(paths.running, JSON.stringify({ bundle: hash }));

const ModeFile = Schema.Struct({ write: Schema.Boolean });

export const readMode = Effect.fn("readMode")(function* (paths: DevPaths) {
  const mode = yield* readJsonIfPresent(paths.mode, ModeFile);
  return mode ?? { write: false };
});

export const writeMode = (paths: DevPaths, write: boolean) =>
  writeState(paths.mode, JSON.stringify({ write }));

const ReadySchema = Schema.Struct({ pid: Schema.Number, bundle: Schema.String });
export type Ready = typeof ReadySchema.Type;

export const writeReady = (paths: DevPaths, ready: Ready) =>
  writeState(paths.ready, JSON.stringify(ready));

export const readReady = (paths: DevPaths) => readJsonIfPresent(paths.ready, ReadySchema);

const readPidFile = (paths: DevPaths) =>
  Effect.map(readTextIfPresent(paths.pid), (text) =>
    text === undefined ? undefined : Number(text),
  );

// A daemon that a newer one replaced must not empty the xcconfig or remove the pid file on its
// way out.
export const ownsPidFile = Effect.fn("ownsPidFile")(function* (
  paths: DevPaths,
  pid: number = process.pid,
) {
  const owner = yield* readPidFile(paths);
  return owner === pid;
});

export const daemonReady = Effect.fn("daemonReady")(function* (paths: DevPaths, bundle?: string) {
  const expected = bundle ?? (yield* programHash(paths));
  const ready = yield* readReady(paths);
  if (ready === undefined || ready.bundle !== expected) return false;
  const alive = yield* isAlive(ready.pid);
  if (!alive) return false;
  const owns = yield* ownsPidFile(paths, ready.pid);
  if (!owns) return false;
  return yield* xcconfigEnabled(paths);
});

export const runsInstalledBundle = Effect.fn("runsInstalledBundle")(function* (paths: DevPaths) {
  const running = yield* readRunningHash(paths);
  const installed = yield* programHash(paths);
  return running === installed;
});

export const runningPid = Effect.fn("runningPid")(function* (paths: DevPaths) {
  const pid = yield* readPidFile(paths);
  if (pid === undefined || !Number.isInteger(pid) || pid <= 0) return undefined;
  const alive = yield* isAlive(pid);
  return alive ? pid : undefined;
});
