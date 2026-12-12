import { writeFileSync } from "node:fs";
import { describe, expect, it } from "@effect/vitest";
import { Console, Effect, Schema } from "effect";
import { writeXcconfig } from "../../src/dev-xcconfig.ts";
import { devStatus } from "../../src/status/status.ts";
import { EXIT_ERROR, EXIT_OK } from "@warmbuild/core/process/exit-codes";
import { StatusReport } from "../../src/status/report.ts";
import { capture, devHome } from "../dev-home.ts";

describe("status --json", () => {
  it.live("reports a cache that is off with exit 1, in the schema", () =>
    Effect.gen(function* () {
      const { out, console } = capture();
      const code = yield* devStatus({ json: true, diagnose: () => Effect.succeed([]) }).pipe(
        Effect.provideService(Console.Console, console),
      );
      expect(code).toBe(EXIT_ERROR);
      const status = Schema.decodeUnknownSync(StatusReport)(JSON.parse(out.join("\n")));
      expect(status).toMatchObject({ running: false, pid: null, account: null, lastBuild: null });
    }).pipe(Effect.provide(devHome().layer)),
  );
});

describe("status on a busy Mac", () => {
  const homeWithSilentServer = () => {
    const dev = devHome();
    writeFileSync(dev.paths.pid, String(process.pid));
    writeFileSync(dev.paths.socket, "");
    return dev;
  };
  const noAnswer = () => Effect.succeed(false);

  it.live("reports a server that is slow to answer as running, with exit 0", () => {
    const dev = homeWithSilentServer();
    return Effect.gen(function* () {
      yield* writeXcconfig(dev.paths, true);
      const { out, console } = capture();
      const options = { json: true, answers: noAnswer, diagnose: () => Effect.succeed([]) };
      const code = yield* devStatus(options).pipe(Effect.provideService(Console.Console, console));
      expect(code).toBe(EXIT_OK);
      const status = Schema.decodeUnknownSync(StatusReport)(JSON.parse(out.join("\n")));
      expect(status).toMatchObject({ running: true, server: "slow", pid: process.pid });
    }).pipe(Effect.provide(dev.layer));
  });

  it.live("takes the pid from launchd while the daemon boots", () => {
    const dev = devHome();
    return Effect.gen(function* () {
      const { out, console } = capture();
      const options = {
        json: true,
        answers: noAnswer,
        launchdPid: () => Effect.succeed<number | undefined>(process.pid),
        diagnose: () => Effect.succeed([]),
      };
      const code = yield* devStatus(options).pipe(Effect.provideService(Console.Console, console));
      expect(code).toBe(EXIT_ERROR);
      const status = Schema.decodeUnknownSync(StatusReport)(JSON.parse(out.join("\n")));
      expect(status).toMatchObject({ running: false, server: "starting", pid: process.pid });
    }).pipe(Effect.provide(dev.layer));
  });
});

describe("status reads the daemon's scan", () => {
  const savedScan = {
    repositories: ["/Users/you/src/app"],
    worktrees: ["/Users/you/src/app", "/Users/you/src/app-feature"],
    projects: { App: "ios" },
    conflicts: [],
    unmappable: [],
  };

  const statusJsonWith = (answers: () => Effect.Effect<boolean>) =>
    Effect.gen(function* () {
      const { out, console } = capture();
      const options = { json: true, answers, diagnose: () => Effect.succeed([]) };
      yield* devStatus(options).pipe(Effect.provideService(Console.Console, console));
      return Schema.decodeUnknownSync(StatusReport)(JSON.parse(out.join("\n")));
    });

  it.live("while the daemon runs, instead of starting git for every worktree", () => {
    const dev = devHome();
    writeFileSync(dev.paths.pid, String(process.pid));
    writeFileSync(dev.paths.linked, JSON.stringify(savedScan));
    return Effect.gen(function* () {
      yield* writeXcconfig(dev.paths, true);
      const status = yield* statusJsonWith(() => Effect.succeed(true));
      expect(status.repositories).toEqual(savedScan.repositories);
      expect(status.worktrees.map((worktree) => worktree.path)).toEqual(savedScan.worktrees);
      expect(status.projects).toEqual({ App: "ios" });
    }).pipe(Effect.provide(dev.layer));
  });

  it.live("not when the daemon is off: its last scan may be stale", () => {
    const dev = devHome();
    writeFileSync(dev.paths.linked, JSON.stringify(savedScan));
    return Effect.gen(function* () {
      const status = yield* statusJsonWith(() => Effect.succeed(false));
      expect(status.running).toBe(false);
      expect(status.worktrees).toEqual([]);
    }).pipe(Effect.provide(dev.layer));
  });
});
