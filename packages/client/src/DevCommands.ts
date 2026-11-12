import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { readAccount } from "./Credentials.ts";
import {
  bundleHash,
  readRunningHash,
  writeRunningHash,
  AGENT_LABEL,
  agentPlistPath,
  devPaths,
  gitCheckout,
  guiDomain,
  install,
  launchAgentPlist,
  launchctl,
  mappedCheckouts,
  readLastBuild,
  readMode,
  readStats,
  runningPid,
  summarize,
  track,
  type Tracker,
  writeLastBuild,
  writeMode,
  writeXcconfig,
  xcconfigEnabled,
} from "./Dev.ts";
import { linkSourceRoot, SOURCE_ROOT } from "./Flags.ts";
import { selftest } from "./Selftest.ts";
import { supervise } from "./Supervisor.ts";

type Print = (line: string) => void;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const isMac = process.platform === "darwin";
// How often the daemon follows the link into the xcconfig (`link` also writes it at once).
const SCAN_MS = 5_000;

// The LaunchAgent's process: the supervised server, plus the xcconfig, which points at the server
// only while it answers. When the daemon stops, the xcconfig is emptied, so builds go on without
// the cache instead of failing on a missing socket.
export const runDaemon = async (options: { readonly url: string; readonly write: boolean }) => {
  const paths = devPaths();
  mkdirSync(paths.home, { recursive: true });
  writeFileSync(paths.pid, String(process.pid));
  rmSync(paths.stats, { force: true });
  writeRunningHash(paths, bundleHash(paths));
  // launchctl setenv does not survive a reboot; the LaunchAgent sets it again at every login.
  if (isMac) launchctl(["setenv", "XCODE_XCCONFIG_FILE", paths.xcconfig]);
  const url = readAccount()?.cacheUrl || options.url;
  const done = supervise(["--socket", paths.socket, "--dir", paths.store, "--url", url, "--stats", paths.stats, ...(options.write ? [] : ["--read-only"])]);

  let enabled = false;
  let scannedAt = 0;
  const tracker: Tracker = { changedAt: 0 };
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const now = Date.now();
      if (!enabled && (await selftest(paths.socket, 2000))) {
        enabled = true;
        scannedAt = 0;
        console.log(`warmbuild: serving on ${paths.socket} (${options.write ? "read-write" : "read-only"}), ${url}`);
      }
      if (enabled && now - scannedAt >= SCAN_MS) {
        scannedAt = now;
        writeXcconfig(paths, true, mappedCheckouts(paths).usable);
      }
      const stats = readStats(paths);
      if (stats && track(tracker, stats, now) && tracker.last) writeLastBuild(paths, tracker.last);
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
  writeXcconfig(paths, false);
  rmSync(paths.pid, { force: true });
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

const stopRunning = async (paths: ReturnType<typeof devPaths>) => {
  if (isMac) launchctl(["bootout", `${guiDomain()}/${AGENT_LABEL}`]);
  const pid = runningPid(paths);
  if (pid) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {}
  }
  // The server flushes before it exits; with read-only that is quick.
  await waitUntil(150_000, () => runningPid(paths) === undefined);
};

const linkHere = (dir: string, print: Print) => {
  const checkout = gitCheckout(dir);
  if (!checkout) return undefined;
  const link = linkSourceRoot(checkout);
  if (!link.linked) print(`warmbuild: could not link ${SOURCE_ROOT} (${link.reason}); #filePath and the debugger will not find sources`);
  if (/\s/.test(checkout)) print(`warmbuild: ${checkout} has a space in its path; Xcode's prefix maps cannot hold it, so its keys will not match CI`);
  return checkout;
};

export const devStart = async (options: { readonly write: boolean; readonly agent: boolean; readonly print: Print }) => {
  const { print } = options;
  const paths = devPaths();
  mkdirSync(paths.home, { recursive: true });
  const { node } = install(paths);
  const checkout = linkHere(process.cwd(), print);
  if (!checkout) print("warmbuild: not in a git checkout, so no checkout is mapped yet; run warmbuild link in your repository");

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

  const ready = await waitUntil(30_000, async () => xcconfigEnabled(paths) && (await selftest(paths.socket, 2000)));
  if (!ready) {
    print(`warmbuild: the cache server did not start; builds run without it. See ${paths.log}`);
    return 1;
  }
  // A running daemon rescans every 30 s; this makes a new checkout count right away.
  writeXcconfig(paths, true, mappedCheckouts(paths).usable);

  const account = readAccount();
  print(`Warmbuild is on (${options.write ? "read-write" : "read-only"}).`);
  if (!account || account.expiresAt < Date.now()) print("Not signed in: builds use only this Mac's cache. Run: warmbuild login");
  else print(`Account: ${account.tenant}`);
  if (checkout) print(`Checkout: ${checkout} (as ${SOURCE_ROOT}, like CI)`);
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
  const checkout = linkHere(options.dir, options.print);
  if (!checkout) {
    options.print(`warmbuild: ${options.dir} is not in a git checkout`);
    return 1;
  }
  if (xcconfigEnabled(paths)) writeXcconfig(paths, true, mappedCheckouts(paths).usable);
  options.print(`${SOURCE_ROOT} → ${checkout}`);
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
  let linked: string | undefined;
  try {
    linked = readlinkSync(SOURCE_ROOT);
  } catch {
    linked = undefined;
  }
  const { usable, skipped } = mappedCheckouts(paths);
  const last = readLastBuild(paths);
  const summary = last ? summarize(last.counters) : undefined;
  const status = {
    running: serving,
    mode: readMode(paths).write ? "read-write" : "read-only",
    xcconfig: paths.xcconfig,
    account: signedIn ? account.tenant : null,
    tokenExpiresAt: signedIn ? account.expiresAt : null,
    sourceRoot: linked ?? null,
    checkouts: usable,
    unmappable: skipped,
    lastBuild: last && summary ? { startedAt: last.startedAt, endedAt: last.endedAt, ...summary } : null,
  };
  if (options.json) {
    options.print(JSON.stringify(status, null, 2));
    return serving ? 0 : 1;
  }
  const p = options.print;
  p(serving ? `Warmbuild: on (${status.mode}), pid ${pid}` : "Warmbuild: off, builds run without the cache (warmbuild start)");
  p(signedIn ? `Account: ${account.tenant} (token until ${new Date(account.expiresAt).toLocaleDateString()})` : "Account: not signed in, only this Mac's cache is used (warmbuild login)");
  p(`Source root: ${SOURCE_ROOT} → ${linked ?? "(no link)"}`);
  p(`Mapped checkout: ${usable[0] ?? "none (run warmbuild link in your repository)"}`);
  for (const s of skipped) p(`  not mapped (space in the path): ${s}`);
  if (last && summary) {
    const pct = Math.round(summary.hitRate * 100);
    p(
      `Last build (${ago(Date.now() - last.endedAt)}): hits ${summary.hits} (${summary.remoteHits} from Warmbuild, ${summary.localHits} local), misses ${summary.misses}, hit rate ${pct}%, down ${summary.mbDown.toFixed(1)} MB, up ${summary.mbUp.toFixed(1)} MB${summary.httpFailures ? `, failed requests ${summary.httpFailures}` : ""}`,
    );
  } else p("Last build: none seen yet");
  return serving ? 0 : 1;
};
