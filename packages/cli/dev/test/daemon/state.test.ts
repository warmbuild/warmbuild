import { mkdirSync, writeFileSync } from "node:fs";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import {
  readMode,
  readRunningHash,
  runningPid,
  runsInstalledBundle,
  writeRunningHash,
} from "../../src/daemon/state.ts";
import { devPaths } from "../../src/dev.ts";
import { programHash } from "../../src/program-install.ts";
import { temp } from "../linked/repo-fixtures.ts";

const NO_SUCH_PID = 999_999;

const freshHome = () => {
  const paths = devPaths(temp());
  mkdirSync(paths.bin, { recursive: true });
  writeFileSync(paths.program, "// installed version\n");
  return paths;
};

describe("daemon state files", () => {
  it.effect("reads defaults when nothing was written yet", () =>
    Effect.gen(function* () {
      const paths = freshHome();
      const hash = yield* readRunningHash(paths);
      const mode = yield* readMode(paths);
      expect(hash).toBe("");
      expect(mode).toEqual({ write: false });
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("finds a running daemon only for a live, valid pid", () =>
    Effect.gen(function* () {
      const paths = freshHome();
      const missing = yield* runningPid(paths);
      writeFileSync(paths.pid, "not a pid");
      const garbage = yield* runningPid(paths);
      writeFileSync(paths.pid, String(NO_SUCH_PID));
      const dead = yield* runningPid(paths);
      writeFileSync(paths.pid, String(process.pid));
      const alive = yield* runningPid(paths);
      expect([missing, garbage, dead]).toEqual([undefined, undefined, undefined]);
      expect(alive).toBe(process.pid);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("tells whether the daemon runs the installed program", () =>
    Effect.gen(function* () {
      const paths = freshHome();
      yield* writeRunningHash(paths, "an older bundle");
      const older = yield* runsInstalledBundle(paths);
      const installed = yield* programHash(paths);
      yield* writeRunningHash(paths, installed);
      const current = yield* runsInstalledBundle(paths);
      expect(older).toBe(false);
      expect(current).toBe(true);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
