import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { devPaths, linkRepo, seenBuildsPath, writeXcconfig } from "../src/dev.ts";
import {
  agoText,
  type CiFill,
  type CiFillState,
  type Check,
  checkLines,
  ciFillNotices,
  ciFillState,
  diagnose,
  formatChecks,
  firstProblem,
  inTmp,
  lowHitRate,
  xcodeBuild,
  xcodeLabel,
} from "../src/doctor.ts";
import { INCLUDE_LINE } from "../src/project-include.ts";
import { noticesLines, plainStyle } from "@warmbuild/core/terminal-output";
import { compareVersions, readUpdateState, update, updateDue } from "../src/update.ts";
import { VERSION } from "@warmbuild/core/version";
import type { XcodeApp } from "../src/xcode-restart.ts";

const temp = () => realpathSync(mkdtempSync(join(tmpdir(), "wb-doctor-")));
const git = (cwd: string, ...args: Array<string>) =>
  execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...args],
    { cwd, encoding: "utf8" },
  ).trim();

const app = (files: Record<string, string> = { "project.yml": "name: App\n" }) => {
  const dir = join(temp(), "app");
  mkdirSync(dir);
  git(dir, "init", "-q");
  for (const [rel, text] of Object.entries(files)) writeFileSync(join(dir, rel), text);
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "one");
  return dir;
};

// No XCODE_XCCONFIG_FILE unless a test sets it, whatever the shell running the tests has.
const environment = (variables: Record<string, string>) =>
  ConfigProvider.layer(
    ConfigProvider.fromEnvRecord({
      HOME: process.env.HOME ?? "",
      // Never this Mac's own sign-in.
      WARMBUILD_CREDENTIALS: join(temp(), "credentials.json"),
      ...variables,
    }),
  );

const services = Layer.mergeAll(FetchHttpClient.layer, environment({})).pipe(
  Layer.provideMerge(NodeServices.layer),
);

const withXcconfig = (xcconfig: string) =>
  Effect.provide(environment({ XCODE_XCCONFIG_FILE: xcconfig }));

const byId = (checks: ReadonlyArray<{ id: string }>, id: string) =>
  checks.find((c) => c.id === id) as
    | { id: string; ok: boolean; detail: string; fix?: string; skipped?: boolean }
    | undefined;

const XCODE_26_1 = "Xcode 26.1 Build version 17B55";

const CI_FILL: CiFill = {
  id: 7,
  sha: "0123abcd4567",
  ref: "refs/heads/main",
  createdAt: 1_700_000_000_000,
  xcode: XCODE_26_1,
  hits: 90,
  misses: 10,
};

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
      // With the include line in the project, this shell needs no variable.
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
        // The shell has it now, but the last build here ran without it.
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

  it.live("compares Xcode and the commit with CI's last fill", () =>
    Effect.gen(function* () {
      const paths = devPaths(temp());
      const dir = app();
      const fillSha = git(dir, "rev-parse", "HEAD");
      git(dir, "remote", "add", "origin", "git@github.com:acme/app.git");
      git(dir, "commit", "-q", "--allow-empty", "-m", "two");
      git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
      yield* linkRepo(paths, dir);
      const fill = {
        id: 7,
        sha: fillSha,
        ref: "refs/heads/main",
        createdAt: Date.now() - 3600_000,
        xcode: "Xcode 26.1 Build version 17B55",
        hits: 90,
        misses: 10,
      };
      const checks = yield* diagnose({
        paths,
        cwd: dir,
        network: true,
        answers: () => Effect.succeed(true),
        xcodeDerivedData: Effect.succeed(undefined),
        xcode: Effect.succeed("Xcode 27.1 Build version 18A10"),
        latest: Effect.succeed(VERSION),
        ci: () => Effect.succeed(fill),
        account: { tenant: "acme", expiresAt: Date.now() + 86_400_000 },
      });
      expect(byId(checks, "xcode")).toMatchObject({
        ok: false,
        detail: expect.stringContaining("Xcode 26.1 (17B55)"),
      });
      expect(byId(checks, "ci")).toMatchObject({
        ok: false,
        detail: expect.stringContaining("1 newer commit"),
      });
      expect(byId(checks, "version")).toMatchObject({ ok: true });
      const none = yield* diagnose({
        paths,
        cwd: dir,
        network: true,
        answers: () => Effect.succeed(true),
        xcodeDerivedData: Effect.succeed(undefined),
        latest: Effect.succeed("99.0.0"),
        ci: () => Effect.succeed(undefined),
        account: { tenant: "acme", expiresAt: Date.now() + 86_400_000 },
      });
      expect(byId(none, "ci")).toMatchObject({
        ok: false,
        fix: expect.stringContaining("warmbuild/action@v1"),
      });
      expect(byId(none, "version")).toMatchObject({ ok: false, fix: "warmbuild update" });
    }).pipe(Effect.provide(services)),
  );

  it.live("decides what start says about CI's fill", () =>
    Effect.gen(function* () {
      const dir = app();
      const fill = { ...CI_FILL, createdAt: Date.now() };
      const ask = (signedIn: boolean, lookUp: () => Effect.Effect<CiFill | undefined, unknown>) =>
        ciFillState({
          checkout: dir,
          signedIn,
          timeout: "1 second",
          lookUp,
          xcode: Effect.succeed(XCODE_26_1),
        });
      const filled = () => Effect.succeed(fill);
      expect(
        yield* ciFillState({ checkout: undefined, signedIn: true, timeout: "1 second" }),
      ).toEqual({ kind: "no-checkout" });
      expect(yield* ask(true, filled)).toEqual({ kind: "not-on-github", checkout: dir });
      git(dir, "remote", "add", "origin", "https://github.com/acme/app.git");
      expect(yield* ask(false, filled)).toEqual({ kind: "signed-out", repository: "acme/app" });
      expect(yield* ask(true, filled)).toEqual({
        kind: "filled",
        repository: "acme/app",
        fill,
        mine: XCODE_26_1,
      });
      expect(yield* ask(true, () => Effect.succeed(undefined))).toEqual({
        kind: "unfilled",
        repository: "acme/app",
        mine: XCODE_26_1,
      });
      const offline = yield* ask(true, () => Effect.fail(new Error("fetch failed")));
      expect(offline).toEqual({
        kind: "unreachable",
        repository: "acme/app",
        reason: "fetch failed",
      });
      const hanging = yield* ask(true, () => Effect.never);
      expect(hanging.kind).toBe("unreachable");
    }).pipe(Effect.provide(services)),
  );

  it("says whether CI has filled the cache for this Xcode", () => {
    const now = CI_FILL.createdAt + 3 * 3600_000;
    const repository = "acme/app";
    const linesOf = (state: CiFillState) => noticesLines(plainStyle, ciFillNotices(state, now));
    expect(linesOf({ kind: "filled", repository, fill: CI_FILL, mine: XCODE_26_1 })).toEqual([
      "  ✓ CI has filled the cache for acme/app with Xcode 26.1 (17B55), as this Mac has " +
        "(main at 0123abcd, 3 h ago, its own hit rate 90%).",
    ]);
    const other = linesOf({
      kind: "filled",
      repository,
      fill: CI_FILL,
      mine: "Xcode 27.1 Build version 18A10",
    });
    expect(other).toHaveLength(2);
    expect(other[0]).toMatch(/^  ! .*not with this Mac's Xcode 27.1 \(18A10\)/);
    expect(other[0]).toContain("a different Xcode version never hits");
    expect(other[1]).toBe(
      "    Use the same Xcode as CI (xcode-select -s), or move CI to Xcode 27.1 (18A10).",
    );
    const unknownXcode = linesOf({ kind: "filled", repository, fill: CI_FILL, mine: undefined });
    expect(unknownXcode[1]).toContain("– Could not read this Mac's Xcode");
    expect(linesOf({ kind: "unfilled", repository, mine: XCODE_26_1 })).toEqual([
      "  ! CI has not filled the cache for acme/app yet: builds compile locally until it does.",
      "    The GitHub Action warmbuild/action@v1 fills it on a push to the default branch, " +
        "building with Xcode 26.1 (17B55), as this Mac has; a different Xcode version never hits.",
    ]);
    expect(linesOf({ kind: "signed-out", repository })).toEqual([
      "  ! CI cache: not signed in, so whether CI has filled it for acme/app is unknown and " +
        "nothing from CI hits. Run:",
      "      warmbuild login",
    ]);
    expect(linesOf({ kind: "unreachable", repository, reason: "timed out" })[0]).toContain(
      "offline? timed out",
    );
    expect(linesOf({ kind: "not-on-github", checkout: "/x" })[0]).toContain("no GitHub remote");
    expect(linesOf({ kind: "no-checkout" })).toEqual([]);
    const noLookups = { ...CI_FILL, hits: 0, misses: 0 };
    expect(
      linesOf({ kind: "filled", repository, fill: noLookups, mine: XCODE_26_1 })[0],
    ).not.toContain("hit rate");
  });

  it("prints each check with its mark, and a fix as a command to copy or as an instruction", () => {
    const checks: ReadonlyArray<Check> = [
      {
        id: "server",
        ok: false,
        detail: "The cache server is not running.",
        fix: "warmbuild start   (in your repository)",
      },
      { id: "account", ok: true, detail: "Signed in to acme." },
      {
        id: "derived-data",
        ok: false,
        detail: "DerivedData is under /tmp.",
        fix: "Xcode > Settings > Locations > Derived Data: Default",
      },
      {
        id: "mapped",
        ok: false,
        detail: "App is not mapped.",
        fix: "warmbuild status lists the projects; check out main",
      },
      { id: "ci", ok: false, detail: "CI filled a commit this checkout lacks.", fix: "git fetch" },
      {
        id: "version",
        ok: true,
        skipped: true,
        detail: "Could not check the latest release: offline",
      },
    ];
    expect(formatChecks(checks)).toEqual([
      "  ✗ The cache server is not running.",
      "      warmbuild start",
      "      (in your repository)",
      "  ✓ Signed in to acme.",
      "  ! DerivedData is under /tmp.",
      "    fix: Xcode > Settings > Locations > Derived Data: Default",
      "  ! App is not mapped.",
      "    fix: warmbuild status lists the projects; check out main",
      "  ! CI filled a commit this checkout lacks.",
      "      git fetch",
      "  – Could not check the latest release: offline",
      "",
      "4 problems found.",
    ]);
    expect(checkLines([{ id: "account", ok: true, detail: "Signed in." }])).toEqual([
      "  ✓ Signed in.",
    ]);
  });

  it("says how long ago", () => {
    const now = 1_000_000_000_000;
    expect(agoText(now - 60_000, now)).toBe("under an hour ago");
    expect(agoText(now - 5 * 3600_000, now)).toBe("5 h ago");
    expect(agoText(now - 3 * 86_400_000, now)).toBe("3 days ago");
  });

  it("helpers", () => {
    expect(inTmp("/private/tmp/x")).toBe(true);
    expect(inTmp("/tmp")).toBe(true);
    expect(inTmp("/Users/a/tmpdir")).toBe(false);
    expect(xcodeBuild("Xcode 26.1 Build version 17B55")).toBe("17B55");
    expect(xcodeLabel("Xcode 26.1 Build version 17B55")).toBe("Xcode 26.1 (17B55)");
    expect(lowHitRate(3, 97)).toBe(true);
    expect(lowHitRate(3, 7)).toBe(false);
    expect(lowHitRate(90, 10)).toBe(false);
  });
});

describe("self-update", () => {
  const releaseOf = (
    version: string,
    asset: string,
    body: string | Uint8Array,
    checksumOf: string | Uint8Array = body,
  ) => {
    const files = new Map<string, string | Uint8Array>([
      [`/r/download/v${version}/${asset}`, body],
      [
        `/r/download/v${version}/${asset}.sha256`,
        `${createHash("sha256").update(checksumOf).digest("hex")}  ${asset}\n`,
      ],
    ]);
    return (async (input: string | URL | Request) => {
      const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
      if (path === "/r/latest")
        return new Response(null, {
          status: 302,
          headers: { location: `https://example.test/r/tag/v${version}` },
        });
      const body = files.get(path);
      return new Response(body ?? "", { status: body === undefined ? 404 : 200 });
    }) as typeof fetch;
  };
  const release = (version: string, bundle: string, checksumOf = bundle) =>
    releaseOf(version, "warmbuild.mjs", bundle, checksumOf);

  // The HTTP client on a fake fetch, so no request leaves the test.
  const answering = (fetchImpl: typeof fetch) =>
    Effect.provide(
      FetchHttpClient.layer.pipe(
        Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetchImpl)),
        Layer.provideMerge(NodeServices.layer),
      ),
    );

  const releases = "https://example.test/r";

  it.live("installs a newer release after checking its SHA-256, and nothing otherwise", () =>
    Effect.gen(function* () {
      const paths = devPaths(temp());
      mkdirSync(paths.bin, { recursive: true });
      writeFileSync(paths.program, "old");
      expect(
        yield* update(paths, { current: "1.10.0", releases }).pipe(
          answering(release("1.10.0", "same")),
        ),
      ).toEqual({ kind: "current", version: "1.10.0", latest: "1.10.0" });
      expect(readFileSync(paths.program, "utf8")).toBe("old");
      const mismatch = yield* Effect.flip(
        update(paths, { current: "1.10.0", releases }).pipe(
          answering(release("1.11.0", "evil", "good")),
        ),
      );
      expect(mismatch.message).toContain("checksum mismatch");
      expect(readFileSync(paths.program, "utf8")).toBe("old");
      expect((yield* readUpdateState(paths).pipe(answering(fetch)))?.error).toContain(
        "checksum mismatch",
      );
      expect(
        yield* update(paths, { current: "1.10.0", releases }).pipe(
          answering(release("1.11.0", "new")),
        ),
      ).toMatchObject({ kind: "installed", from: "1.10.0", to: "1.11.0" });
      expect(readFileSync(paths.program, "utf8")).toBe("new");
      expect(statSync(paths.program).mode & 0o777).toBe(0o644);
      // Never back to an older one.
      expect(
        (yield* update(paths, { current: "1.11.0", releases }).pipe(
          answering(release("1.10.0", "older")),
        )).kind,
      ).toBe("current");
    }),
  );

  it.live("updates the single binary from this architecture's gzipped asset", () =>
    Effect.gen(function* () {
      const paths = devPaths(temp(), "binary");
      mkdirSync(paths.bin, { recursive: true });
      writeFileSync(paths.program, "old binary");
      const asset = `warmbuild-darwin-${process.arch}.gz`;
      const gzipped = gzipSync("new binary");
      expect(
        yield* update(paths, { current: "1.10.0", releases }).pipe(
          answering(releaseOf("1.11.0", asset, gzipped)),
        ),
      ).toMatchObject({ kind: "installed", to: "1.11.0" });
      expect(readFileSync(paths.program, "utf8")).toBe("new binary");
      expect(statSync(paths.program).mode & 0o777).toBe(0o755);
      const broken = yield* Effect.flip(
        update(paths, { current: "1.11.0", releases }).pipe(
          answering(releaseOf("1.12.0", asset, "not gzip")),
        ),
      );
      expect(broken.message).toContain("is not a valid download");
      expect(readFileSync(paths.program, "utf8")).toBe("new binary");
    }),
  );

  it.effect("checks once a day, an hour after a failure", () =>
    Effect.gen(function* () {
      const paths = devPaths(temp());
      yield* TestClock.setTime(1_000);
      expect(yield* updateDue(paths)).toBe(true);
      yield* update(paths, { current: "1.0.0", releases }).pipe(answering(release("1.0.0", "x")));
      yield* TestClock.setTime(1_000 + 3600_000);
      expect(yield* updateDue(paths)).toBe(false);
      yield* TestClock.setTime(1_000 + 24 * 3600_000);
      expect(yield* updateDue(paths)).toBe(true);
      yield* TestClock.setTime(1_000);
      const serverError = (async () => new Response("", { status: 500 })) as typeof fetch;
      yield* Effect.ignore(
        update(paths, { current: "1.0.0", releases }).pipe(answering(serverError)),
      );
      yield* TestClock.setTime(1_000 + 3600_000);
      expect(yield* updateDue(paths)).toBe(true);
      expect(compareVersions("1.10.0", "1.9.1")).toBeGreaterThan(0);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
