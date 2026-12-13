import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Console, Effect } from "effect";
import { daemonReady, ownsPidFile, writeReady } from "../../src/daemon/state.ts";
import { devPaths } from "../../src/dev.ts";
import { type Starting, stillStartingLabel, waitForDaemon } from "../../src/daemon/wait.ts";
import { writeXcconfig } from "../../src/dev-xcconfig.ts";
import { programHash } from "../../src/program-install.ts";
import { temp } from "../linked/repo-fixtures.ts";

describe("start on a slow Mac", () => {
  const noLaunchd = () => Effect.succeed(undefined);

  const daemonHome = () => {
    const paths = devPaths(temp());
    mkdirSync(paths.bin, { recursive: true });
    writeFileSync(paths.program, "// new version\n");
    return paths;
  };

  it.live("waits for the daemon's ready signal, however long it takes, not a fixed timeout", () =>
    Effect.gen(function* () {
      const paths = daemonHome();
      writeFileSync(paths.pid, String(process.pid));
      yield* writeXcconfig(paths, false);
      const turnOn = Effect.gen(function* () {
        yield* Effect.sleep("1500 millis");
        yield* writeXcconfig(paths, true);
        yield* writeReady(paths, { pid: process.pid, bundle: yield* programHash(paths) });
      });
      yield* Effect.forkChild(turnOn);
      const lines: Array<string> = [];
      const result = yield* waitForDaemon(paths, {
        noticeMs: 200,
        pollMs: 50,
        deadMs: 500,
        answers: () => Effect.succeed(true),
        launchdPid: noLaunchd,
      }).pipe(
        Effect.provideService(Console.Console, {
          ...globalThis.console,
          log: (...args: Array<unknown>) => void lines.push(args.join(" ")),
        }),
      );
      expect(result).toBe("ready");
      expect(lines.join("\n")).toContain("still starting");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live(
    "does not take an older version's ready signal or a stale xcconfig for the new daemon",
    () =>
      Effect.gen(function* () {
        const paths = daemonHome();
        writeFileSync(paths.pid, String(process.pid));
        yield* writeXcconfig(paths, true);
        yield* writeReady(paths, { pid: process.pid, bundle: "an older bundle" });
        expect(yield* daemonReady(paths)).toBe(false);
        expect(
          yield* waitForDaemon(paths, {
            maxMs: 300,
            pollMs: 50,
            answers: () => Effect.succeed(true),
            launchdPid: noLaunchd,
          }),
        ).toBe("starting");
        rmSync(paths.pid);
        expect(
          yield* waitForDaemon(paths, {
            deadMs: 200,
            pollMs: 50,
            answers: () => Effect.succeed(true),
            launchdPid: noLaunchd,
          }),
        ).toBe("dead");
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("keeps waiting while launchd's process boots, before it has written the pid file", () =>
    Effect.gen(function* () {
      const paths = daemonHome();
      const lines: Array<string> = [];
      const result = yield* waitForDaemon(paths, {
        maxMs: 600,
        deadMs: 200,
        noticeMs: 100,
        pollMs: 50,
        answers: () => Effect.succeed(true),
        launchdPid: () => Effect.succeed(process.pid),
      }).pipe(
        Effect.provideService(Console.Console, {
          ...globalThis.console,
          log: (...args: Array<unknown>) => void lines.push(args.join(" ")),
        }),
      );
      expect(result).toBe("starting");
      expect(lines.join("\n")).toContain(`launchd started it (pid ${process.pid})`);
      expect(lines.filter((line) => line.includes("still starting"))).toHaveLength(1);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("tells start's spinner what it waits for on every poll, instead of printing", () =>
    Effect.gen(function* () {
      const paths = daemonHome();
      const told: Array<Starting> = [];
      const lines: Array<string> = [];
      yield* waitForDaemon(paths, {
        maxMs: 400,
        deadMs: 200,
        noticeMs: 100,
        pollMs: 50,
        answers: () => Effect.succeed(true),
        launchdPid: () => Effect.succeed(process.pid),
        slowStart: (starting) => Effect.sync(() => told.push(starting)),
      }).pipe(
        Effect.provideService(Console.Console, {
          ...globalThis.console,
          log: (...args: Array<unknown>) => void lines.push(args.join(" ")),
        }),
      );
      expect(told.length).toBeGreaterThan(1);
      expect(stillStartingLabel(told[0]!)).toMatch(
        new RegExp(
          `^Still starting \\(load \\d+\\): launchd started it \\(pid ${process.pid}\\), ` +
            "and it has not finished booting…$",
        ),
      );
      expect(lines).toEqual([]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live(
    "lets only the daemon in the pid file stop the cache, so a replaced one cannot turn it off",
    () =>
      Effect.gen(function* () {
        const paths = daemonHome();
        writeFileSync(paths.pid, "999999");
        expect(yield* ownsPidFile(paths)).toBe(false);
        writeFileSync(paths.pid, String(process.pid));
        expect(yield* ownsPidFile(paths)).toBe(true);
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
