import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { devPaths } from "../../src/dev.ts";
import { writeXcconfig } from "../../src/dev-xcconfig.ts";
import { diagnose } from "../../src/doctor/doctor.ts";
import { INCLUDE_LINE } from "../../src/include/line.ts";
import { linkRepo } from "../../src/linked/repos.ts";
import { seenBuildsPath } from "../../src/builds/seen-builds.ts";
import { app, byId, services, temp, withXcconfig } from "./fixtures.ts";

describe("doctor", () => {
  it.live("does not blame the xcconfig for a build `warmbuild run` started", () =>
    Effect.gen(function* () {
      const paths = devPaths(temp());
      const dir = app();
      yield* linkRepo(paths, dir);
      yield* writeXcconfig(paths, true);
      const now = Date.now();
      const runBuild = {
        pid: 3,
        worktree: dir,
        xcconfigEnv: false,
        settingsInArgs: true,
        startedAt: now - 40_000,
        endedAt: now - 30_000,
        asked: false,
      };
      writeFileSync(seenBuildsPath(paths), JSON.stringify([runBuild]));
      const checks = yield* diagnose({
        paths,
        cwd: dir,
        network: false,
        answers: () => Effect.succeed(true),
        xcodeDerivedData: Effect.succeed(undefined),
      }).pipe(withXcconfig(paths.xcconfig));
      expect(byId(checks, "xcconfig")).toMatchObject({ ok: true });
    }).pipe(Effect.provide(services)),
  );

  it.live("does not tell a checkout built with `warmbuild run` to export the variable", () =>
    Effect.gen(function* () {
      const paths = devPaths(temp());
      const dir = app();
      yield* linkRepo(paths, dir);
      yield* writeXcconfig(paths, true);
      const now = Date.now();
      const runBuild = {
        pid: 3,
        worktree: dir,
        xcconfigEnv: false,
        settingsInArgs: true,
        startedAt: now - 40_000,
        endedAt: now - 30_000,
        asked: false,
      };
      writeFileSync(seenBuildsPath(paths), JSON.stringify([runBuild]));
      const checks = yield* diagnose({
        paths,
        cwd: dir,
        network: false,
        answers: () => Effect.succeed(true),
        xcodeDerivedData: Effect.succeed(undefined),
      });
      const check = byId(checks, "xcconfig");
      expect(check).toMatchObject({ ok: true });
      expect(check?.detail).toContain("warmbuild run");
      expect(JSON.stringify(check)).not.toContain("export XCODE_XCCONFIG_FILE");
    }).pipe(Effect.provide(services)),
  );

  it.live("finds DerivedData under /tmp and builds that did not use the xcconfig", () =>
    Effect.gen(function* () {
      const paths = devPaths(temp());
      const dir = app();
      yield* linkRepo(paths, dir);
      yield* writeXcconfig(paths, true);
      const now = Date.now();
      writeFileSync(
        seenBuildsPath(paths),
        JSON.stringify([
          {
            pid: 1,
            worktree: dir,
            derivedData: "/private/tmp/dd",
            xcconfigEnv: true,
            startedAt: now - 60_000,
            endedAt: now - 50_000,
            asked: true,
          },
          {
            pid: 2,
            worktree: dir,
            xcconfigEnv: false,
            startedAt: now - 40_000,
            endedAt: now - 30_000,
            asked: false,
          },
        ]),
      );
      const checks = yield* diagnose({
        paths,
        cwd: dir,
        network: false,
        answers: () => Effect.succeed(true),
        xcodeDerivedData: Effect.succeed(undefined),
      }).pipe(withXcconfig(paths.xcconfig));
      expect(byId(checks, "derived-data")).toMatchObject({
        ok: false,
        detail: expect.stringContaining("/private/tmp/dd"),
      });
      expect(byId(checks, "xcconfig")).toMatchObject({
        ok: false,
        detail: expect.stringContaining("did not use the Warmbuild xcconfig"),
      });
      writeFileSync(join(dir, "Warmbuild.xcconfig"), `${INCLUDE_LINE}\n`);
      writeFileSync(seenBuildsPath(paths), "[]");
      const fixed = yield* diagnose({
        paths,
        cwd: dir,
        network: false,
        answers: () => Effect.succeed(true),
        xcodeDerivedData: Effect.succeed("/tmp/DD"),
      });
      expect(byId(fixed, "xcconfig")).toMatchObject({ ok: true });
      expect(byId(fixed, "derived-data")).toMatchObject({
        ok: false,
        fix: expect.stringContaining("Derived Data: Default"),
      });
    }).pipe(Effect.provide(services)),
  );

  it.live(
    "an include does not reach Swift package targets: xcodebuild still needs XCODE_XCCONFIG_FILE",
    () =>
      Effect.gen(function* () {
        const paths = devPaths(temp());
        const dir = app({
          "project.yml":
            "name: App\nconfigFiles:\n  Debug: Warmbuild.xcconfig\npackages:\n  Core:\n    path: Core\n",
          "Warmbuild.xcconfig": `${INCLUDE_LINE}\n`,
        });
        yield* linkRepo(paths, dir);
        yield* writeXcconfig(paths, true);
        const bare = yield* diagnose({
          paths,
          cwd: dir,
          network: false,
          answers: () => Effect.succeed(true),
          xcodeDerivedData: Effect.succeed(undefined),
        });
        expect(byId(bare, "xcconfig")).toMatchObject({
          ok: false,
          detail: expect.stringContaining("Swift packages (Core)"),
          fix: expect.stringContaining("export XCODE_XCCONFIG_FILE"),
        });
        expect(byId(bare, "mapped")).toMatchObject({ ok: true });
        const withVariable = yield* diagnose({
          paths,
          cwd: dir,
          network: false,
          answers: () => Effect.succeed(true),
          xcodeDerivedData: Effect.succeed(undefined),
        }).pipe(withXcconfig(paths.xcconfig));
        expect(byId(withVariable, "xcconfig")).toMatchObject({ ok: true });
        const now = Date.now();
        writeFileSync(
          seenBuildsPath(paths),
          JSON.stringify([
            {
              pid: 3,
              worktree: dir,
              xcconfigEnv: false,
              startedAt: now - 40_000,
              endedAt: now - 30_000,
              asked: true,
            },
          ]),
        );
        const last = yield* diagnose({
          paths,
          cwd: dir,
          network: false,
          answers: () => Effect.succeed(true),
          xcodeDerivedData: Effect.succeed(undefined),
        }).pipe(withXcconfig(paths.xcconfig));
        expect(byId(last, "xcconfig")).toMatchObject({
          ok: false,
          detail: expect.stringContaining("its Swift packages (Core) did not"),
        });
      }).pipe(Effect.provide(services)),
  );
});
