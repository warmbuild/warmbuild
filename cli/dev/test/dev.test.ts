import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Console, Effect } from "effect";
import {
  assignSlots,
  programHash,
  daemonReady,
  devPaths,
  ownsPidFile,
  readRepos,
  writeReady,
  gitCheckout,
  IDLE_MS,
  install,
  launchAgentPlist,
  launcher,
  linkRepo,
  parseLaunchdPid,
  readProjects,
  scanLinked,
  type SlotTracker,
  summarize,
  track,
  trackSlots,
  type Tracker,
  writeXcconfig,
  xcconfigEnabled,
  xcodeIdentifier,
  closedBuild,
} from "../src/dev.ts";
import { writeFileSync } from "node:fs";
import { statNames } from "@warmbuild/cas/stats";
import { type Starting, stillStartingLabel, waitForDaemon } from "../src/dev-commands.ts";

const temp = () => realpathSync(mkdtempSync(join(tmpdir(), "wb-dev-")));
const git = (cwd: string, ...args: Array<string>) =>
  execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...args],
    { cwd, stdio: "ignore" },
  );

const repoWithWorktrees = () => {
  const dir = temp();
  const main = join(dir, "app");
  mkdirSync(join(main, "ios"), { recursive: true });
  git(main, "init");
  git(main, "commit", "--allow-empty", "-m", "init");
  git(main, "worktree", "add", "-b", "feature", join(dir, "app-feature"));
  // A worktree nested inside the main checkout (as some agents make them).
  git(main, "worktree", "add", "-b", "nested", join(main, ".worktrees", "nested"));
  return { dir, main };
};

describe("checkouts", () => {
  it.live("maps the repository root, not the directory the build starts in", () =>
    Effect.gen(function* () {
      const { main } = repoWithWorktrees();
      expect(yield* gitCheckout(join(main, "ios"))).toBe(main);
      expect(yield* gitCheckout(temp())).toBeUndefined();
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("maps every worktree of a linked repository, each build its own checkout", () =>
    Effect.gen(function* () {
      const { dir, main } = repoWithWorktrees();
      const paths = devPaths(temp());
      expect(yield* scanLinked(paths)).toMatchObject({ worktrees: [], projects: new Map() });
      // XcodeGen's project.yml in ios/ and a local Swift package, as in a typical app repository.
      writeFileSync(join(main, "ios", "project.yml"), "name: App\n");
      mkdirSync(join(main, "Packages", "Kit"), { recursive: true });
      writeFileSync(
        join(main, "Packages", "Kit", "Package.swift"),
        'let package = Package(\n  name: "Kit",\n  targets: [])\n',
      );
      git(main, "add", "-A");
      git(main, "commit", "-m", "projects");
      // Linked from a worktree: the whole repository counts.
      expect((yield* linkRepo(paths, join(dir, "app-feature")))?.checkout).toBe(
        join(dir, "app-feature"),
      );
      const linked = yield* scanLinked(paths);
      expect(linked.worktrees).toEqual([
        main,
        join(dir, "app-feature"),
        join(main, ".worktrees", "nested"),
      ]);
      expect(linked.projects).toEqual(
        new Map([
          ["App", "ios"],
          ["Kit", "Packages/Kit"],
        ]),
      );
      yield* writeXcconfig(paths, true, linked.projects);
      const text = readFileSync(paths.xcconfig, "utf8");
      expect(text).toContain("WARMBUILD_ROOT_App = $(SRCROOT)/..\n");
      expect(text).toContain("WARMBUILD_ROOT_Kit = $(SRCROOT)/../..\n");
      expect(text).toContain(
        "WARMBUILD_CHECKOUT_RAW = $(WARMBUILD_ROOT_$(PROJECT_NAME):default=/dev/null/warmbuild-unmapped)\n",
      );
      const swift = text.split("\n").find((l) => l.startsWith("WARMBUILD_SWIFT_MAPS_all = "))!;
      expect(swift.endsWith(" $(WARMBUILD_CHECKOUT)=/tmp/warmbuild/src")).toBe(true);
      // No checkout by its path: the xcconfig is the same for all of them.
      expect(text).not.toContain(main);
      expect(text).toContain(`COMPILATION_CACHE_REMOTE_SERVICE_PATH = ${paths.socket}`);
      expect(text).toContain(
        "COMPILATION_CACHE_CAS_PATH = $(WARMBUILD_DERIVED_DATA)/CompilationCache.noindex\n",
      );
      expect(yield* xcconfigEnabled(paths)).toBe(true);
      expect(yield* readProjects(paths)).toEqual(linked.projects);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("maps a project where most worktrees have it, and leaves out a tie", () =>
    Effect.gen(function* () {
      const { dir, main } = repoWithWorktrees();
      const paths = devPaths(temp());
      writeFileSync(join(main, "ios", "project.yml"), "name: App\n");
      git(main, "add", "-A");
      git(main, "commit", "-m", "app");
      // Another repository with an App project at its root.
      const other = join(dir, "other");
      mkdirSync(other);
      git(other, "init");
      writeFileSync(join(other, "project.yml"), "name: App\n");
      git(other, "add", "-A");
      git(other, "commit", "-m", "app");
      // Only main has ios/App (its worktrees are at the first commit); `other` has it at the root.
      yield* linkRepo(paths, main);
      yield* linkRepo(paths, other);
      const linked = yield* scanLinked(paths);
      expect(linked.projects.has("App")).toBe(false);
      expect(linked.conflicts).toEqual(["App"]);
      // A third checkout with ios/App: two against one, the majority wins.
      const third = join(dir, "third");
      mkdirSync(join(third, "ios"), { recursive: true });
      git(third, "init");
      writeFileSync(join(third, "ios", "project.yml"), "name: App\n");
      git(third, "add", "-A");
      git(third, "commit", "-m", "app");
      yield* linkRepo(paths, third);
      expect(yield* scanLinked(paths)).toMatchObject({ conflicts: [] });
      expect((yield* scanLinked(paths)).projects.get("App")).toBe("ios");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("gives each worktree its own socket, looked up from its checkout's identifier", () =>
    Effect.gen(function* () {
      const paths = devPaths("/Users/dev/.warmbuild");
      const home = temp();
      const p = {
        ...paths,
        slotTable: join(home, "slots.json"),
        xcconfig: join(home, "x.xcconfig"),
        projects: join(home, "p.json"),
      };
      expect(xcodeIdentifier("/Users/dev/.herdr/worktrees/billet/props-set-2")).toBe(
        "_Users_dev__herdr_worktrees_billet_props_set_2",
      );
      expect(xcodeIdentifier("2x")).toBe("_2x");
      const first = yield* assignSlots(p, [
        "/Users/dev/app",
        "/Users/dev/app-b",
        "/Users/dev/app_b",
        "/Users/dev/app c",
      ]);
      // app-b and app_b look the same to Xcode; a space cannot be in a prefix map.
      expect(first).toEqual({ "/Users/dev/app": 0 });
      // Slots stay with their worktrees; freed ones are reused.
      expect(yield* assignSlots(p, ["/Users/dev/new", "/Users/dev/app"])).toEqual({
        "/Users/dev/app": 0,
        "/Users/dev/new": 1,
      });
      expect(yield* assignSlots(p, ["/Users/dev/new", "/Users/dev/other"])).toEqual({
        "/Users/dev/new": 1,
        "/Users/dev/other": 0,
      });
      yield* writeXcconfig(p, true, new Map([["App", "ios"]]), { "/Users/dev/new": 1 });
      const text = readFileSync(p.xcconfig, "utf8");
      expect(text).toContain("WARMBUILD_SOCKET__Users_dev_new = /Users/dev/.warmbuild/s/1.sock\n");
      expect(text).toContain(
        "COMPILATION_CACHE_REMOTE_SERVICE_PATH = $(WARMBUILD_SOCKET_$(WARMBUILD_CHECKOUT:identifier):default=/Users/dev/.warmbuild/warmbuild.sock)\n",
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it("splits each socket's lookups into builds", () => {
    const t: SlotTracker = { slots: new Map() };
    expect(trackSlots(t, { "0": { hits: 10, misses: 2 } }, 1000)).toEqual(["0"]);
    expect(t.slots.get("0")!.build).toMatchObject({ hits: 10, misses: 2 });
    expect(trackSlots(t, { "0": { hits: 10, misses: 2 } }, 3000)).toEqual([]);
    trackSlots(t, { "0": { hits: 15, misses: 2 }, "1": { hits: 1, misses: 0 } }, 5000);
    expect(t.slots.get("0")!.build).toMatchObject({
      startedAt: 1000,
      endedAt: 5000,
      hits: 15,
      misses: 2,
    });
    trackSlots(
      t,
      { "0": { hits: 20, misses: 3 }, "1": { hits: 1, misses: 0 } },
      5000 + IDLE_MS + 1,
    );
    expect(t.slots.get("0")!.build).toMatchObject({
      startedAt: 5000 + IDLE_MS + 1,
      hits: 5,
      misses: 1,
    });
    expect(t.slots.get("1")!.build).toMatchObject({ hits: 1, misses: 0 });
  });

  it.live("empties the xcconfig when stopped, so builds run without the cache", () =>
    Effect.gen(function* () {
      const paths = devPaths(temp());
      expect(yield* writeXcconfig(paths, true)).toBe(true);
      expect(yield* writeXcconfig(paths, true)).toBe(false);
      yield* writeXcconfig(paths, false);
      expect(yield* xcconfigEnabled(paths)).toBe(false);
      expect(readFileSync(paths.xcconfig, "utf8")).not.toContain("COMPILATION_CACHE");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it("writes a LaunchAgent that runs the installed bundle read-only unless asked", () => {
    const paths = devPaths("/Users/dev/.warmbuild", "bundle");
    const plist = launchAgentPlist(paths, launcher(paths, "/opt/homebrew/bin/node"), false);
    expect(plist).toContain("<string>/opt/homebrew/bin/node</string>");
    expect(plist).toContain("<string>/Users/dev/.warmbuild/bin/warmbuild.mjs</string>");
    expect(plist).toContain("<string>daemon</string>");
    expect(plist).not.toContain("--write");
    expect(launchAgentPlist(paths, launcher(paths, "/opt/homebrew/bin/node"), true)).toContain(
      "<string>--write</string>",
    );
  });

  it("runs the single binary itself, with no node and no bundle", () => {
    const paths = devPaths("/Users/dev/.warmbuild", "binary");
    expect(paths.program).toBe("/Users/dev/.warmbuild/bin/warmbuild");
    const plist = launchAgentPlist(paths, launcher(paths, "/opt/homebrew/bin/node"), false);
    expect(plist).toContain(
      "<array>\n    <string>/Users/dev/.warmbuild/bin/warmbuild</string>\n    <string>daemon</string>",
    );
    expect(plist).not.toContain("node");
    expect(plist).not.toContain("warmbuild.mjs");
  });

  it.effect("installs the running binary as the command and drops a stale bundle", () =>
    Effect.gen(function* () {
      const home = mkdtempSync(join(tmpdir(), "wb-binary-"));
      const paths = devPaths(home, "binary");
      const running = join(home, "downloaded-warmbuild");
      writeFileSync(running, "binary v2");
      mkdirSync(paths.bin, { recursive: true });
      writeFileSync(paths.bundle, "// an older bundle");
      const installed = yield* install(paths, running);
      expect(installed.launcher).toEqual([paths.command]);
      expect(readFileSync(paths.command, "utf8")).toBe("binary v2");
      expect(statSync(paths.command).mode & 0o777).toBe(0o755);
      expect(existsSync(paths.bundle)).toBe(false);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

const counters = (values: Partial<Record<(typeof statNames)[number], number>>) =>
  Object.fromEntries(statNames.map((n) => [n, values[n] ?? 0])) as Record<
    (typeof statNames)[number],
    number
  >;

describe("last build", () => {
  it("splits the server's running totals into builds at a quiet gap", () => {
    const t: Tracker = { changedAt: 0 };
    let now = 1_000_000;
    track(t, counters({ kvRemoteHits: 5, kvMisses: 5 }), now);
    now += 2000;
    expect(track(t, counters({ kvRemoteHits: 5, kvMisses: 5 }), now)).toBe(false);
    now += 2000;
    track(t, counters({ kvRemoteHits: 50, kvMisses: 6, bytesDown: 3e6 }), now);
    now += 2000;
    track(t, counters({ kvRemoteHits: 90, kvLocalHits: 10, kvMisses: 10, bytesDown: 5e6 }), now);
    expect(summarize(t.last!.counters)).toMatchObject({
      hits: 95,
      misses: 5,
      remoteHits: 85,
      localHits: 10,
      mbDown: 5,
    });
    now += IDLE_MS + 5000;
    track(t, counters({ kvRemoteHits: 90, kvLocalHits: 30, kvMisses: 10, bytesDown: 5e6 }), now);
    expect(summarize(t.last!.counters)).toMatchObject({
      hits: 20,
      misses: 0,
      hitRate: 1,
      mbDown: 0,
    });
    expect(t.last!.startedAt).toBe(now);
  });

  it("hands over the build a quiet gap closed, from its first lookup to its last", () => {
    const t: Tracker = { changedAt: 0 };
    track(t, counters({}), 1_000);
    track(t, counters({ kvMisses: 40 }), 2_000);
    track(t, counters({ kvMisses: 100, kvLocalHits: 2 }), 12_000);
    const before = t.last;
    track(t, counters({ kvMisses: 100, kvLocalHits: 3 }), 14_000);
    expect(closedBuild(before, t.last)).toBeUndefined();
    const ended = t.last;
    track(t, counters({ kvMisses: 100, kvLocalHits: 50 }), 14_000 + IDLE_MS + 1_000);
    expect(closedBuild(ended, t.last)).toEqual({ hits: 3, misses: 100, durationMs: 12_000 });
  });

  it("starts again from zero when the server restarted", () => {
    const t: Tracker = { changedAt: 0 };
    track(t, counters({ kvLocalHits: 100 }), 1);
    track(t, counters({ kvLocalHits: 3, kvMisses: 1 }), 2);
    expect(summarize(t.last!.counters)).toMatchObject({ hits: 3, misses: 1 });
  });
});

describe("start on a slow Mac", () => {
  it.live(
    "records each repository once, by its main checkout, and reads 1.9.0's .git entries as the same one",
    () =>
      Effect.gen(function* () {
        const { dir, main } = repoWithWorktrees();
        const paths = devPaths(temp());
        // 1.9.0 wrote the shared git directory; an entry for the checkout made it appear twice.
        writeFileSync(paths.repos, JSON.stringify({ repos: [main, join(main, ".git")] }));
        expect(yield* readRepos(paths)).toEqual([main]);
        expect((yield* scanLinked(paths)).worktrees).toEqual([
          main,
          join(dir, "app-feature"),
          join(main, ".worktrees", "nested"),
        ]);
        expect((yield* linkRepo(paths, join(dir, "app-feature")))?.root).toBe(main);
        expect(JSON.parse(readFileSync(paths.repos, "utf8"))).toEqual({ repos: [main] });
        // With each worktree once, every one gets a socket of its own.
        expect(
          Object.keys(yield* assignSlots(paths, (yield* scanLinked(paths)).worktrees)),
        ).toHaveLength(3);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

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
      // The daemon is up (its pid file), but the busy Mac has not let it answer yet.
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
        // No daemon at all: give up, but only once none has run for a while.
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

  it("reads the running process from launchctl print, and nothing when it is not running", () => {
    const printed = "gui/501/com.warmbuild.cache = {\n\tstate = running\n\tpid = 68903\n}";
    expect(parseLaunchdPid(printed)).toBe(68903);
    expect(parseLaunchdPid("gui/501/com.warmbuild.cache = {\n\tstate = waiting\n}")).toBe(
      undefined,
    );
  });

  it.live(
    "keeps waiting while launchd's process boots, before it has written the pid file",
    () =>
      Effect.gen(function* () {
        const paths = daemonHome();
        // The old daemon's pid file is gone and the new one has not written its own yet.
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
