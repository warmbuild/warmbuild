import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { addRepo, devPaths, gitCheckout, IDLE_MS, launchAgentPlist, mappedCheckouts, summarize, track, type Tracker, worktreesOf, writeXcconfig, xcconfigEnabled } from "../src/Dev.ts";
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

  it("maps every worktree of a registered repository to /tmp/warmbuild/src, nested ones first", () => {
    const { dir, main } = repoWithWorktrees();
    expect(worktreesOf(main).sort()).toEqual([main, join(dir, "app-feature"), join(main, ".worktrees", "nested")].sort());
    const paths = devPaths(temp());
    addRepo(paths, main);
    addRepo(paths, main);
    const { usable } = mappedCheckouts(paths);
    expect(usable).toHaveLength(3);
    writeXcconfig(paths, true, usable);
    const text = readFileSync(paths.xcconfig, "utf8");
    const swift = text.split("\n").find((l) => l.startsWith("SWIFT_OTHER_PREFIX_MAPPINGS = "))!;
    expect(swift).toContain("$(PROJECT_TEMP_DIR)=/tmp/warmbuild/derived/temp $(BUILT_PRODUCTS_DIR)=/tmp/warmbuild/derived/products $(OBJROOT)/../..=/tmp/warmbuild/derived/root");
    const nested = swift.indexOf(`${join(main, ".worktrees", "nested")}=/tmp/warmbuild/src`);
    const root = swift.indexOf(`${main}=/tmp/warmbuild/src`);
    expect(nested).toBeGreaterThan(0);
    expect(root).toBeGreaterThan(nested);
    expect(swift).toContain(`${join(dir, "app-feature")}=/tmp/warmbuild/src`);
    expect(text).toContain(`COMPILATION_CACHE_REMOTE_SERVICE_PATH = ${paths.socket}`);
    expect(text).toContain("SWIFT_ENABLE_PROJECT_PREFIX_MAPPING = NO");
    expect(xcconfigEnabled(paths)).toBe(true);
  });

  it("empties the xcconfig when stopped, so builds run without the cache", () => {
    const paths = devPaths(temp());
    expect(writeXcconfig(paths, true, [])).toBe(true);
    expect(writeXcconfig(paths, true, [])).toBe(false);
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
