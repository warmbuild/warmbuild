import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { readAccount } from "./Credentials.ts";
import {
  alive,
  bundleHash,
  daemonReady,
  ownsPidFile,
  readProjects,
  readRunningHash,
  writeReady,
  writeRunningHash,
  AGENT_LABEL,
  agentPlistPath,
  devPaths,
  gitCheckout,
  guiDomain,
  install,
  launchAgentPlist,
  launchctl,
  linkRepo,
  type ProjectScans,
  readLastBuild,
  readMode,
  readRepos,
  readStats,
  scanLinked,
  assignSlots,
  readSlots,
  readWorktreeBuilds,
  type SlotTracker,
  trackSlots,
  writeWorktreeBuilds,
  runningPid,
  summarize,
  track,
  type Tracker,
  writeLastBuild,
  writeMode,
  writeXcconfig,
  xcconfigEnabled,
  type DevPaths,
} from "./Dev.ts";
import { runningXcodebuilds, worktreeOfBuild } from "./LocalBuilds.ts";
import { linkSourceRoot, SOURCE_ROOT } from "./Flags.ts";
import { repoOf } from "./Worktrees.ts";

const repoCommonDir = (dir: string) => repoOf(dir)?.commonDir;
import { selftest } from "./Selftest.ts";
import { supervise } from "./Supervisor.ts";

type Print = (line: string) => void;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const isMac = process.platform === "darwin";
// How long a selftest call may take: on a Mac under heavy load (swapping, load average in the
// hundreds) a healthy server can take seconds to answer.
const SELFTEST_MS = 10_000;
// How often the daemon lists the linked repositories' worktrees and projects into the xcconfig
// (`start` and `link` also write it at once), and looks for running xcodebuilds.
const SCAN_MS = 5_000;

// Points /tmp/warmbuild/src at the checkout of the newest xcodebuild running in a linked worktree:
// keys do not depend on the link, but #filePath and the debugger follow it.
const followBuilds = (worktrees: ReadonlyArray<string>, seen: Set<number>) => {
  const running = runningXcodebuilds();
  for (const pid of [...seen]) if (!running.some((b) => b.pid === pid)) seen.delete(pid);
  let newest: string | undefined;
  for (const b of running) {
    if (seen.has(b.pid)) continue;
    seen.add(b.pid);
    newest = worktreeOfBuild(b, worktrees) ?? newest;
  }
  if (newest && !/\s/.test(newest)) linkSourceRoot(newest);
};

export const runDaemon = async (options: { readonly url: string; readonly write: boolean }) => {
  const paths = devPaths();
  mkdirSync(paths.home, { recursive: true });
  writeFileSync(paths.pid, String(process.pid));
  rmSync(paths.ready, { force: true });
  rmSync(paths.stats, { force: true });
  const bundle = bundleHash(paths);
  writeRunningHash(paths, bundle);
  // launchctl setenv does not survive a reboot; the LaunchAgent sets it again at every login.
  if (isMac) launchctl(["setenv", "XCODE_XCCONFIG_FILE", paths.xcconfig]);
  const url = readAccount()?.cacheUrl || options.url;
  rmSync(paths.worktreeBuilds, { force: true });
  const done = supervise([
    "--socket",
    paths.socket,
    "--dir",
    paths.store,
    "--url",
    url,
    "--stats",
    paths.stats,
    "--slots",
    paths.slots,
    ...(options.write ? [] : ["--read-only"]),
  ]);

  let enabled = false;
  let scannedAt = 0;
  const scans: ProjectScans = new Map();
  let worktrees: ReadonlyArray<string> = [];
  const seen = new Set<number>();
  let slots: Record<string, number> = {};
  const slotTracker: SlotTracker = { slots: new Map() };
  const tracker: Tracker = { changedAt: 0 };
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const now = Date.now();
      if (!enabled && (await selftest(paths.socket, SELFTEST_MS))) {
        enabled = true;
        scannedAt = 0;
        // Point builds at the server at once, with the projects and slots last found: scanning many
        // worktrees on a busy Mac can take minutes, and the scan below refreshes them.
        writeXcconfig(paths, true, readProjects(paths), readSlots(paths));
        writeReady(paths, { pid: process.pid, bundle });
        console.log(`warmbuild: serving on ${paths.socket} (${options.write ? "read-write" : "read-only"}), ${url}`);
      }
      if (enabled && now - scannedAt >= SCAN_MS) {
        scannedAt = now;
        const linked = scanLinked(paths, scans, now);
        worktrees = linked.worktrees;
        slots = assignSlots(paths, worktrees);
        writeXcconfig(paths, true, linked.projects, slots);
      }
      if (enabled && isMac && worktrees.length > 0) followBuilds(worktrees, seen);
      const stats = readStats(paths);
      if (stats && track(tracker, stats, now) && tracker.last) writeLastBuild(paths, tracker.last);
      const changed = stats?.tags ? trackSlots(slotTracker, stats.tags, now) : [];
      if (changed.length) {
        const bySlot = new Map(Object.entries(slots).map(([w, n]) => [String(n), w]));
        const builds = readWorktreeBuilds(paths);
        for (const tag of changed) {
          const w = bySlot.get(tag);
          const b = slotTracker.slots.get(tag)?.build;
          if (w && b) builds[w] = b;
        }
        writeWorktreeBuilds(paths, builds);
      }
    } catch (e) {
      console.error(`warmbuild: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => void tick(), 2000);
  void tick();
  const code = await done;
  clearInterval(timer);
  // A newer daemon that replaced this one owns the xcconfig and the pid file now.
  if (ownsPidFile(paths)) {
    writeXcconfig(paths, false);
    rmSync(paths.ready, { force: true });
    rmSync(paths.pid, { force: true });
  }
  process.exit(code);
};

const waitUntil = async (ms: number, check: () => Promise<boolean> | boolean) => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await sleep(500);
  }
  return false;
};

const kill = (pid: number, signal: NodeJS.Signals) => {
  try {
    process.kill(pid, signal);
  } catch {}
};

// `serve` processes on this Mac's socket that no daemon stops any more: an older daemon's server
// left behind when the daemon was killed.
const strayServers = (paths: DevPaths) =>
  (spawnSync("pgrep", ["-f", `serve --socket ${paths.socket}`], { encoding: "utf8", timeout: 10_000 }).stdout ?? "")
    .split("\n")
    .map(Number)
    .filter((p) => Number.isInteger(p) && p > 0 && p !== process.pid);

// Stops the running daemon, whichever version it is, and waits until it and its server are gone.
const stopRunning = async (paths: DevPaths) => {
  const pid = runningPid(paths);
  if (isMac) launchctl(["bootout", `${guiDomain()}/${AGENT_LABEL}`]);
  if (pid) {
    kill(pid, "SIGTERM");
    // The server flushes before it exits; with read-only that is quick.
    if (!(await waitUntil(150_000, () => !alive(pid)))) {
      // Its process group holds its server too.
      kill(-pid, "SIGKILL");
      kill(pid, "SIGKILL");
      await waitUntil(10_000, () => !alive(pid));
    }
  }
  const stray = strayServers(paths);
  for (const p of stray) kill(p, "SIGTERM");
  if (!(await waitUntil(15_000, () => stray.every((p) => !alive(p))))) for (const p of stray) kill(p, "SIGKILL");
  rmSync(paths.ready, { force: true });
  if (runningPid(paths) === undefined) rmSync(paths.pid, { force: true });
};

// Waits for the daemon's ready signal for as long as a daemon is alive to give it: a busy Mac can
// take minutes to start node, the server and the first scan. Gives up after `maxMs`, or when no
// daemon has been running for `deadMs`.
export const waitForDaemon = async (
  paths: DevPaths,
  print: Print,
  options: {
    readonly maxMs?: number;
    readonly deadMs?: number;
    readonly noticeMs?: number;
    readonly pollMs?: number;
    readonly answers?: (socket: string) => Promise<boolean>;
  } = {},
): Promise<"ready" | "starting" | "dead"> => {
  const { maxMs = 15 * 60_000, deadMs = 120_000, noticeMs = 30_000, pollMs = 500, answers = (socket) => selftest(socket, SELFTEST_MS) } = options;
  const bundle = bundleHash(paths);
  const started = Date.now();
  let seenAt = started;
  let noticed = false;
  for (;;) {
    const now = Date.now();
    if (runningPid(paths) !== undefined) seenAt = now;
    if (daemonReady(paths, bundle) && (await answers(paths.socket))) return "ready";
    if (now - seenAt > deadMs) return "dead";
    if (now - started > maxMs) return "starting";
    if (!noticed && now - started > noticeMs) {
      noticed = true;
      print("warmbuild: the cache server is still starting (this Mac is busy); waiting for it…");
    }
    await sleep(pollMs);
  }
};

// Adds this repository (all its worktrees) to the mapped ones and points the link here.
const linkHere = (paths: DevPaths, dir: string, print: Print) => {
  const repo = linkRepo(paths, dir);
  if (!repo) return undefined;
  const link = linkSourceRoot(repo.checkout);
  if (!link.linked) print(`warmbuild: could not link ${SOURCE_ROOT} (${link.reason}); #filePath and the debugger will not find sources`);
  if (/\s/.test(repo.checkout)) print(`warmbuild: ${repo.checkout} has a space in its path; Xcode's prefix maps cannot hold it, so its keys will not match CI`);
  return repo;
};

const worktreesShare = (worktree: string, repo: { readonly commonDir: string } | undefined) => repo !== undefined && repoCommonDir(worktree) === repo.commonDir;

export const devStart = async (options: { readonly write: boolean; readonly agent: boolean; readonly print: Print }) => {
  const { print } = options;
  const paths = devPaths();
  mkdirSync(paths.home, { recursive: true });
  const { node } = install(paths);
  const repo = linkHere(paths, process.cwd(), print);
  const checkout = repo?.checkout;
  if (!checkout) {
    const known = readRepos(paths).length;
    print(
      known
        ? `Not in a git checkout: keeping the ${known} linked repositor${known === 1 ? "y" : "ies"} (warmbuild status lists them).`
        : "Not in a git checkout, so no repository is linked yet: run warmbuild start (or warmbuild link) in your repository.",
    );
  }

  const running = runningPid(paths);
  // Another mode, or a new version installed since the daemon started: restart it.
  const modeChanged = readMode(paths).write !== options.write || (running !== undefined && readRunningHash(paths) !== bundleHash(paths));
  writeMode(paths, options.write);
  if (options.agent) {
    const plist = launchAgentPlist(paths, node, options.write);
    const path = agentPlistPath();
    const current = existsSync(path) ? readFileSync(path, "utf8") : "";
    if (!running || current !== plist || modeChanged) {
      if (running || current) await stopRunning(paths);
      mkdirSync(`${process.env.HOME}/Library/LaunchAgents`, { recursive: true });
      writeFileSync(path, plist);
      let ok = false;
      for (let i = 0; i < 5 && !ok; i++) {
        const r = launchctl(["bootstrap", guiDomain(), path]);
        ok = r.status === 0;
        if (!ok) await sleep(1000);
      }
      if (!ok) {
        print(`warmbuild: launchctl could not load ${path}; try warmbuild start --no-agent`);
        return 1;
      }
    }
  } else if (!running || modeChanged) {
    if (running) await stopRunning(paths);
    const out = openSync(paths.log, "a");
    const child = spawn(node, [paths.bundle, "daemon", ...(options.write ? ["--write"] : [])], { detached: true, stdio: ["ignore", out, out] });
    child.unref();
    closeSync(out);
  }

  const ready = await waitForDaemon(paths, print);
  if (ready === "starting") {
    print(`warmbuild: the cache server is still starting; it turns the cache on by itself when it is ready (warmbuild status shows it). See ${paths.log}`);
    return 1;
  }
  if (ready === "dead") {
    print(`warmbuild: the cache server did not start; builds run without it. See ${paths.log}`);
    return 1;
  }
  // A running daemon rescans every few seconds; this makes a new repository count right away.
  const linked = scanLinked(paths);
  writeXcconfig(paths, true, linked.projects, assignSlots(paths, linked.worktrees));

  const account = readAccount();
  print(`Warmbuild is on (${options.write ? "read-write" : "read-only"}).`);
  if (!account || account.expiresAt < Date.now()) print("Not signed in: builds use only this Mac's cache. Run: warmbuild login");
  else print(`Account: ${account.tenant}`);
  if (checkout) {
    const mine = linked.worktrees.filter((w) => worktreesShare(w, repo));
    print(`Repository: ${checkout} and its ${mine.length - 1 > 0 ? `${mine.length - 1} other worktree${mine.length === 2 ? "" : "s"}` : "future worktrees"}, each as ${SOURCE_ROOT} like CI`);
    print(`Projects: ${[...linked.projects].map(([n, d]) => `${n} (${d || "."})`).join(", ") || "none found yet (the daemon looks again every few seconds)"}`);
    if (linked.conflicts.length) print(`Not mapped (one name at two places, as many worktrees each): ${linked.conflicts.join(", ")}`);
  }
  print(`xcconfig: ${paths.xcconfig}`);
  print("");
  print("xcodebuild: add this to ~/.zshrc (new shells pick it up):");
  print(`  export XCODE_XCCONFIG_FILE="${paths.xcconfig}"`);
  if (isMac) print("Xcode: quit and reopen it once; it reads XCODE_XCCONFIG_FILE from launchd, which Warmbuild set.");
  if (!process.env.PATH?.split(":").includes(paths.bin)) print(`The warmbuild command: add ${paths.bin} to PATH, or call ${paths.wrapper}`);
  return 0;
};

export const devStop = async (options: { readonly print: Print }) => {
  const paths = devPaths();
  await stopRunning(paths);
  if (isMac) {
    rmSync(agentPlistPath(), { force: true });
    launchctl(["unsetenv", "XCODE_XCCONFIG_FILE"]);
  }
  writeXcconfig(paths, false);
  rmSync(paths.pid, { force: true });
  options.print("Warmbuild is off: builds run without the cache. warmbuild start turns it back on.");
};

export const devLink = (options: { readonly dir: string; readonly print: Print }) => {
  const paths = devPaths();
  const repo = linkHere(paths, options.dir, options.print);
  if (!repo) {
    options.print(`warmbuild: ${options.dir} is not in a git checkout`);
    return 1;
  }
  if (xcconfigEnabled(paths)) {
    const linked = scanLinked(paths);
    writeXcconfig(paths, true, linked.projects, assignSlots(paths, linked.worktrees));
  }
  options.print(`${SOURCE_ROOT} → ${repo.checkout}`);
  return 0;
};

const ago = (ms: number) => {
  const s = Math.round(ms / 1000);
  if (s < 90) return `${s} s ago`;
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  return `${Math.round(s / 3600)} h ago`;
};

// Exit code 0 when the cache serves builds, 1 when it is off: `warmbuild status || warmbuild start`.
export const devStatus = async (options: { readonly json: boolean; readonly print: Print }) => {
  const paths = devPaths();
  const pid = runningPid(paths);
  const serving = pid !== undefined && xcconfigEnabled(paths) && (await selftest(paths.socket, 2000));
  const account = readAccount();
  const signedIn = account !== undefined && account.expiresAt > Date.now();
  let link: string | undefined;
  try {
    link = readlinkSync(SOURCE_ROOT);
  } catch {
    link = undefined;
  }
  const linked = scanLinked(paths);
  const builds = readWorktreeBuilds(paths);
  const slots = readSlots(paths);
  const last = readLastBuild(paths);
  const summary = last ? summarize(last.counters) : undefined;
  const worktrees = linked.worktrees.map((w) => {
    const b = builds[w];
    const lookups = b ? b.hits + b.misses : 0;
    return {
      path: w,
      // Without a slot (more than 64 worktrees, or a path Xcode's identifiers cannot tell apart) a
      // worktree's builds count only in the total.
      counted: slots[w] !== undefined,
      lastBuild: b ? { ...b, hitRate: lookups === 0 ? 0 : b.hits / lookups } : null,
    };
  });
  const status = {
    running: serving,
    mode: readMode(paths).write ? "read-write" : "read-only",
    xcconfig: paths.xcconfig,
    account: signedIn ? account.tenant : null,
    tokenExpiresAt: signedIn ? account.expiresAt : null,
    sourceRoot: link ?? null,
    // Every mapped worktree (before 1.8: the one mapped checkout).
    checkouts: linked.worktrees.filter((w) => !linked.unmappable.includes(w)),
    repositories: readRepos(paths),
    projects: Object.fromEntries(linked.projects),
    conflicts: linked.conflicts,
    unmappable: linked.unmappable,
    worktrees,
    lastBuild: last && summary ? { startedAt: last.startedAt, endedAt: last.endedAt, ...summary } : null,
  };
  if (options.json) {
    options.print(JSON.stringify(status, null, 2));
    return serving ? 0 : 1;
  }
  const p = options.print;
  p(serving ? `Warmbuild: on (${status.mode}), pid ${pid}` : "Warmbuild: off, builds run without the cache (warmbuild start)");
  p(signedIn ? `Account: ${account.tenant} (token until ${new Date(account.expiresAt).toLocaleDateString()})` : "Account: not signed in, only this Mac's cache is used (warmbuild login)");
  p(`Source root: ${SOURCE_ROOT} → ${link ?? "(no link)"} (for #filePath and the debugger; keys do not depend on it)`);
  if (status.repositories.length === 0) p("Repositories: none (run warmbuild start in your repository)");
  p(`Projects: ${[...linked.projects].map(([n, d]) => `${n} (${d || "."})`).join(", ") || "none"}`);
  if (linked.conflicts.length) p(`  not mapped (one name at two places, as many worktrees each): ${linked.conflicts.join(", ")}`);
  for (const s of linked.unmappable) p(`  not mapped (space in the path): ${s}`);
  if (last && summary) {
    const pct = Math.round(summary.hitRate * 100);
    p(
      `Last build (${ago(Date.now() - last.endedAt)}), all worktrees: hits ${summary.hits} (${summary.remoteHits} from Warmbuild, ${summary.localHits} local), misses ${summary.misses}, hit rate ${pct}%, down ${summary.mbDown.toFixed(1)} MB, up ${summary.mbUp.toFixed(1)} MB${summary.httpFailures ? `, failed requests ${summary.httpFailures}` : ""}`,
    );
  } else p("Last build: none seen yet");
  const built = worktrees.filter((w) => w.lastBuild).sort((a, b) => b.lastBuild!.endedAt - a.lastBuild!.endedAt);
  p(`Worktrees: ${linked.worktrees.length}, ${built.length} built since the cache started`);
  const home = process.env.HOME ?? "";
  for (const w of built) {
    const b = w.lastBuild!;
    const name = home && w.path.startsWith(`${home}/`) ? `~${w.path.slice(home.length)}` : w.path;
    p(`  ${name}: ${ago(Date.now() - b.endedAt)}, hits ${b.hits}, misses ${b.misses}, hit rate ${b.hits + b.misses ? `${Math.round(b.hitRate * 100)}%` : "-"}`);
  }
  const uncounted = worktrees.filter((w) => !w.counted).length;
  if (uncounted) p(`  ${uncounted} worktree${uncounted === 1 ? "" : "s"} without a socket of their own: their builds count only in the total`);
  return serving ? 0 : 1;
};
