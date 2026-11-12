import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { assignSlots, devPaths, gitCheckout, IDLE_MS, launchAgentPlist, linkRepo, readProjects, scanLinked, type SlotTracker, summarize, track, trackSlots, type Tracker, writeXcconfig, xcconfigEnabled, xcodeIdentifier } from "../src/Dev.ts";
import { writeFileSync } from "node:fs";
import { statNames } from "../src/Stats.ts";

const temp = () => realpathSync(mkdtempSync(join(tmpdir(), "wb-dev-")));
const git = (cwd: string, ...args: Array<string>) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...args], { cwd, stdio: "ignore" });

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
  it("maps the repository root, not the directory the build starts in", () => {
    const { main } = repoWithWorktrees();
    expect(gitCheckout(join(main, "ios"))).toBe(main);
    expect(gitCheckout(temp())).toBeUndefined();
  });

  it("maps every worktree of a linked repository, each build its own checkout", () => {
    const { dir, main } = repoWithWorktrees();
    const paths = devPaths(temp());
    expect(scanLinked(paths)).toMatchObject({ worktrees: [], projects: new Map() });
    // XcodeGen's project.yml in ios/ and a local Swift package, as in a typical app repository.
    writeFileSync(join(main, "ios", "project.yml"), "name: App\n");
    mkdirSync(join(main, "Packages", "Kit"), { recursive: true });
    writeFileSync(join(main, "Packages", "Kit", "Package.swift"), 'let package = Package(\n  name: "Kit",\n  targets: [])\n');
    git(main, "add", "-A");
    git(main, "commit", "-m", "projects");
    // Linked from a worktree: the whole repository counts.
    expect(linkRepo(paths, join(dir, "app-feature"))?.checkout).toBe(join(dir, "app-feature"));
    const linked = scanLinked(paths);
    expect(linked.worktrees).toEqual([main, join(dir, "app-feature"), join(main, ".worktrees", "nested")]);
    expect(linked.projects).toEqual(new Map([["App", "ios"], ["Kit", "Packages/Kit"]]));
    writeXcconfig(paths, true, linked.projects);
    const text = readFileSync(paths.xcconfig, "utf8");
    expect(text).toContain("WARMBUILD_ROOT_App = $(SRCROOT)/..\n");
    expect(text).toContain("WARMBUILD_ROOT_Kit = $(SRCROOT)/../..\n");
    expect(text).toContain("WARMBUILD_CHECKOUT_RAW = $(WARMBUILD_ROOT_$(PROJECT_NAME):default=/dev/null/warmbuild-unmapped)\n");
    const swift = text.split("\n").find((l) => l.startsWith("SWIFT_OTHER_PREFIX_MAPPINGS = "))!;
    expect(swift.endsWith(" $(WARMBUILD_CHECKOUT)=/tmp/warmbuild/src")).toBe(true);
    // No checkout by its path: the xcconfig is the same for all of them.
    expect(text).not.toContain(main);
    expect(text).toContain(`COMPILATION_CACHE_REMOTE_SERVICE_PATH = ${paths.socket}`);
    expect(text).toContain("COMPILATION_CACHE_CAS_PATH = $(WARMBUILD_DERIVED_DATA)/CompilationCache.noindex\n");
    expect(xcconfigEnabled(paths)).toBe(true);
    expect(readProjects(paths)).toEqual(linked.projects);
  });

  it("maps a project where most worktrees have it, and leaves out a tie", () => {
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
    linkRepo(paths, main);
    linkRepo(paths, other);
    const linked = scanLinked(paths);
    expect(linked.projects.has("App")).toBe(false);
    expect(linked.conflicts).toEqual(["App"]);
    // A third checkout with ios/App: two against one, the majority wins.
    const third = join(dir, "third");
    mkdirSync(join(third, "ios"), { recursive: true });
    git(third, "init");
    writeFileSync(join(third, "ios", "project.yml"), "name: App\n");
    git(third, "add", "-A");
    git(third, "commit", "-m", "app");
    linkRepo(paths, third);
    expect(scanLinked(paths)).toMatchObject({ conflicts: [] });
    expect(scanLinked(paths).projects.get("App")).toBe("ios");
  });

  it("gives each worktree its own socket, looked up from its checkout's identifier", () => {
    const paths = devPaths("/Users/dev/.warmbuild");
    const home = temp();
    const p = { ...paths, slotTable: join(home, "slots.json"), xcconfig: join(home, "x.xcconfig"), projects: join(home, "p.json") };
    expect(xcodeIdentifier("/Users/dev/.herdr/worktrees/billet/props-set-2")).toBe("_Users_dev__herdr_worktrees_billet_props_set_2");
    expect(xcodeIdentifier("2x")).toBe("_2x");
    const first = assignSlots(p, ["/Users/dev/app", "/Users/dev/app-b", "/Users/dev/app_b", "/Users/dev/app c"]);
    // app-b and app_b look the same to Xcode; a space cannot be in a prefix map.
    expect(first).toEqual({ "/Users/dev/app": 0 });
    // Slots stay with their worktrees; freed ones are reused.
    expect(assignSlots(p, ["/Users/dev/new", "/Users/dev/app"])).toEqual({ "/Users/dev/app": 0, "/Users/dev/new": 1 });
    expect(assignSlots(p, ["/Users/dev/new", "/Users/dev/other"])).toEqual({ "/Users/dev/new": 1, "/Users/dev/other": 0 });
    writeXcconfig(p, true, new Map([["App", "ios"]]), { "/Users/dev/new": 1 });
    const text = readFileSync(p.xcconfig, "utf8");
    expect(text).toContain("WARMBUILD_SOCKET__Users_dev_new = /Users/dev/.warmbuild/s/1.sock\n");
    expect(text).toContain(
      "COMPILATION_CACHE_REMOTE_SERVICE_PATH = $(WARMBUILD_SOCKET_$(WARMBUILD_CHECKOUT:identifier):default=/Users/dev/.warmbuild/warmbuild.sock)\n",
    );
  });

  it("splits each socket's lookups into builds", () => {
    const t: SlotTracker = { slots: new Map() };
    expect(trackSlots(t, { "0": { hits: 10, misses: 2 } }, 1000)).toEqual(["0"]);
    expect(t.slots.get("0")!.build).toMatchObject({ hits: 10, misses: 2 });
    expect(trackSlots(t, { "0": { hits: 10, misses: 2 } }, 3000)).toEqual([]);
    trackSlots(t, { "0": { hits: 15, misses: 2 }, "1": { hits: 1, misses: 0 } }, 5000);
    expect(t.slots.get("0")!.build).toMatchObject({ startedAt: 1000, endedAt: 5000, hits: 15, misses: 2 });
    trackSlots(t, { "0": { hits: 20, misses: 3 }, "1": { hits: 1, misses: 0 } }, 5000 + IDLE_MS + 1);
    expect(t.slots.get("0")!.build).toMatchObject({ startedAt: 5000 + IDLE_MS + 1, hits: 5, misses: 1 });
    expect(t.slots.get("1")!.build).toMatchObject({ hits: 1, misses: 0 });
  });

  it("empties the xcconfig when stopped, so builds run without the cache", () => {
    const paths = devPaths(temp());
    expect(writeXcconfig(paths, true)).toBe(true);
    expect(writeXcconfig(paths, true)).toBe(false);
    writeXcconfig(paths, false);
    expect(xcconfigEnabled(paths)).toBe(false);
    expect(readFileSync(paths.xcconfig, "utf8")).not.toContain("COMPILATION_CACHE");
  });

  it("writes a LaunchAgent that runs the installed bundle read-only unless asked", () => {
    const paths = devPaths("/Users/dev/.warmbuild");
    const plist = launchAgentPlist(paths, "/opt/homebrew/bin/node", false);
    expect(plist).toContain("<string>/Users/dev/.warmbuild/bin/warmbuild.mjs</string>");
    expect(plist).toContain("<string>daemon</string>");
    expect(plist).not.toContain("--write");
    expect(launchAgentPlist(paths, "/opt/homebrew/bin/node", true)).toContain("<string>--write</string>");
  });
});

const counters = (values: Partial<Record<(typeof statNames)[number], number>>) =>
  Object.fromEntries(statNames.map((n) => [n, values[n] ?? 0])) as Record<(typeof statNames)[number], number>;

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
    expect(summarize(t.last!.counters)).toMatchObject({ hits: 95, misses: 5, remoteHits: 85, localHits: 10, mbDown: 5 });
    now += IDLE_MS + 5000;
    track(t, counters({ kvRemoteHits: 90, kvLocalHits: 30, kvMisses: 10, bytesDown: 5e6 }), now);
    expect(summarize(t.last!.counters)).toMatchObject({ hits: 20, misses: 0, hitRate: 1, mbDown: 0 });
    expect(t.last!.startedAt).toBe(now);
  });

  it("starts again from zero when the server restarted", () => {
    const t: Tracker = { changedAt: 0 };
    track(t, counters({ kvLocalHits: 100 }), 1);
    track(t, counters({ kvLocalHits: 3, kvMisses: 1 }), 2);
    expect(summarize(t.last!.counters)).toMatchObject({ hits: 3, misses: 1 });
  });
});
