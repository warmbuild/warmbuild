import { writeFileSync } from "node:fs";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { devPaths } from "../../src/dev.ts";
import { writeXcconfig } from "../../src/dev-xcconfig.ts";
import { diagnose } from "../../src/doctor/doctor.ts";
import { firstProblem } from "../../src/doctor/report.ts";
import type { XcodeApp } from "../../src/xcode-restart.ts";
import { app, byId, services, temp } from "./fixtures.ts";

describe("doctor", () => {
  it.live("names what stops the cache, each with its fix", () =>
    Effect.gen(function* () {
      const paths = devPaths(temp());
      const dir = app();
      const checks = yield* diagnose({
        paths,
        cwd: dir,
        network: false,
        answers: () => Effect.succeed(false),
        xcodeDerivedData: Effect.succeed(undefined),
      });
      expect(byId(checks, "server")).toMatchObject({
        ok: false,
        fix: expect.stringContaining("warmbuild start"),
      });
      expect(byId(checks, "linked")).toMatchObject({ ok: false });
      expect(byId(checks, "xcconfig")).toMatchObject({
        ok: false,
        fix: expect.stringContaining("--add-include"),
      });
      expect(firstProblem(checks)?.id).toBe("server");
    }).pipe(Effect.provide(services)),
  );

  it.live("calls a live server that is slow to answer running, not broken", () =>
    Effect.gen(function* () {
      const paths = devPaths(temp());
      writeFileSync(paths.pid, String(process.pid));
      writeFileSync(paths.socket, "");
      yield* writeXcconfig(paths, true);
      const checks = yield* diagnose({
        paths,
        cwd: app(),
        network: false,
        answers: () => Effect.succeed(false),
        xcodeDerivedData: Effect.succeed(undefined),
      });
      const server = byId(checks, "server");
      expect(server?.detail).toContain(`runs (pid ${process.pid})`);
      expect(server?.detail).toContain("this Mac is busy");
      expect(server?.detail).not.toContain("does not answer");
    }).pipe(Effect.provide(services)),
  );

  it.live("says a daemon that has not pointed builds at its server yet is starting", () =>
    Effect.gen(function* () {
      const paths = devPaths(temp());
      const checks = yield* diagnose({
        paths,
        cwd: app(),
        network: false,
        answers: () => Effect.succeed(false),
        launchdPid: () => Effect.succeed<number | undefined>(process.pid),
        xcodeDerivedData: Effect.succeed(undefined),
      });
      expect(byId(checks, "server")).toMatchObject({
        ok: false,
        detail: expect.stringContaining("is starting"),
        fix: expect.stringContaining("warmbuild wait"),
      });
    }).pipe(Effect.provide(services)),
  );

  it.live("checks that the Xcode app gets the xcconfig from launchd, and has it when open", () =>
    Effect.gen(function* () {
      const paths = devPaths(temp());
      yield* writeXcconfig(paths, true);
      const run = (launchd: string | undefined, xcode?: XcodeApp) =>
        diagnose({
          paths,
          cwd: app(),
          network: false,
          answers: () => Effect.succeed(true),
          xcodeDerivedData: Effect.succeed(undefined),
          launchdXcconfig: Effect.succeed(launchd),
          xcodeApp: Effect.succeed(xcode),
        }).pipe(Effect.map((checks) => byId(checks, "xcode-app")));
      expect(yield* run(undefined)).toMatchObject({
        ok: false,
        detail: expect.stringContaining("launchd gives apps no XCODE_XCCONFIG_FILE"),
        fix: expect.stringContaining("warmbuild start"),
      });
      expect(yield* run("/elsewhere.xcconfig")).toMatchObject({ ok: false });
      expect(yield* run(paths.xcconfig, { pid: 77, hasVariable: false })).toMatchObject({
        ok: false,
        detail: expect.stringContaining("opened before Warmbuild started"),
        fix: "Quit and reopen Xcode.",
      });
      expect(yield* run(paths.xcconfig, { pid: 77, hasVariable: true })).toMatchObject({
        ok: true,
      });
      expect(yield* run(paths.xcconfig)).toMatchObject({ ok: true });
    }).pipe(Effect.provide(services)),
  );

  it.live("outside a repository, does not claim a project includes the xcconfig", () =>
    Effect.gen(function* () {
      const checks = yield* diagnose({
        paths: devPaths(temp()),
        cwd: temp(),
        network: false,
        answers: () => Effect.succeed(false),
        xcodeDerivedData: Effect.succeed(undefined),
      });
      expect(byId(checks, "xcconfig")).toMatchObject({
        skipped: true,
        detail: expect.stringContaining("Not in a repository"),
      });
    }).pipe(Effect.provide(services)),
  );

  it.live("reports each step's checks as they are found, in the order it returns them", () =>
    Effect.gen(function* () {
      const steps: Array<string> = [];
      const found: Array<string> = [];
      const checks = yield* diagnose({
        paths: devPaths(temp()),
        cwd: app(),
        network: false,
        answers: () => Effect.succeed(false),
        xcodeDerivedData: Effect.succeed(undefined),
        progress: {
          step: (label, run) =>
            Effect.andThen(
              Effect.sync(() => steps.push(label)),
              run,
            ),
          found: (more) => Effect.sync(() => found.push(...more.map((check) => check.id))),
        },
      });
      expect(found).toEqual(checks.map((check) => check.id));
      expect(steps[0]).toBe("Checking the cache server…");
    }).pipe(Effect.provide(services)),
  );
});
