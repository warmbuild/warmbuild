import { Cause, Clock, Console, Effect } from "effect";
import { assignSlots, readSlots, type SlotTable } from "../linked/worktree-slots.ts";
import { closedBuild, IDLE_MS, track, writeLastBuild } from "../builds/tracking.ts";
import { programHash } from "../program-install.ts";
import { readConfig } from "../dev-config.ts";
import { readProjects, scanLinked, writeLinked } from "../linked/worktrees.ts";
import {
  readStats,
  readWorktreeBuilds,
  trackSlots,
  writeWorktreeBuilds,
} from "../builds/slot-tracking.ts";
import { writeReady } from "./state.ts";
import { writeXcconfig } from "../dev-xcconfig.ts";
import { rememberColdBuild } from "@warmbuild/report/cold-builds";
import { compilersRunning, runningXcodebuilds } from "@warmbuild/xcode/local-builds";
import { sendSignal } from "@warmbuild/core/process/signals";
import { syncLinkedIncludes } from "../include/local-includes.ts";
import { update, updateDue, type UpdateResult } from "../update/update.ts";
import { modeName } from "../cache-mode.ts";
import { watchBuilds } from "./builds.ts";
import type { DaemonState } from "./loop-state.ts";
import { nixStoreProgram } from "../update/nix-store.ts";
import { SELFTEST_MS, selftestFor } from "./server-selftest.ts";

const isMac = process.platform === "darwin";
const WORKTREE_SCAN_MS = 5_000;
const UPDATE_CHECK_MS = 10 * 60_000;
const BUNDLE_CHECK_MS = 30_000;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const enableOnceServing = (state: DaemonState) =>
  Effect.gen(function* () {
    if (state.enabled) return;
    const serving = yield* selftestFor(SELFTEST_MS)(state.paths.socket);
    if (!serving) return;
    state.enabled = true;
    state.scannedAt = 0;
    const { paths } = state;
    const projects = yield* readProjects(paths);
    const slots = yield* readSlots(paths);
    yield* writeXcconfig(paths, true, projects, slots);
    yield* writeReady(paths, { pid: process.pid, bundle: state.bundle });
    const mode = modeName(state.options.write);
    yield* Console.log(`warmbuild: serving on ${paths.socket} (${mode}), ${state.url}`);
  });

const rescanWorktrees = (state: DaemonState, now: number) =>
  Effect.gen(function* () {
    if (!state.enabled || now - state.scannedAt < WORKTREE_SCAN_MS) return;
    state.scannedAt = now;
    const linked = yield* scanLinked(state.paths, state.scans);
    yield* writeLinked(state.paths, linked);
    state.worktrees = linked.worktrees;
    state.slots = yield* assignSlots(state.paths, state.worktrees);
    yield* writeXcconfig(state.paths, true, linked.projects, state.slots);
    yield* syncLinkedIncludes(state.worktrees, state.paths.xcconfig, state.includeScans);
  });

const updateMessage = (result: UpdateResult) =>
  result.kind === "installed"
    ? `warmbuild: installed ${result.to} (sha256 ${result.sha256}); restarting on it ` +
      "between builds"
    : `warmbuild: ${result.version} is the latest release`;

const updateAndReport = Effect.fnUntraced(function* (state: DaemonState) {
  const result = yield* update(state.paths);
  yield* Console.log(updateMessage(result));
});

const updateOutcome = (state: DaemonState) =>
  updateAndReport(state).pipe(
    Effect.catch((error) => Console.error(`warmbuild: update check failed: ${error.message}`)),
    Effect.ensuring(
      Effect.sync(() => {
        state.updating = false;
      }),
    ),
  );

const checkForUpdate = (state: DaemonState, now: number) =>
  Effect.gen(function* () {
    if (state.updating || now - state.updateCheckedAt <= UPDATE_CHECK_MS) return;
    state.updateCheckedAt = now;
    const config = yield* readConfig(state.paths);
    if (config.autoUpdate === false) return;
    const storeProgram = yield* nixStoreProgram();
    if (storeProgram) return;
    const due = yield* updateDue(state.paths);
    if (!due) return;
    state.updating = true;
    yield* Effect.forkDetach(updateOutcome(state));
  });

const noticeNewBundle = (state: DaemonState, now: number) =>
  Effect.gen(function* () {
    if (state.restartPending || now - state.bundleCheckedAt <= BUNDLE_CHECK_MS) return;
    state.bundleCheckedAt = now;
    const installed = yield* programHash(state.paths);
    if (installed && installed !== state.bundle) state.restartPending = true;
  });

const buildsQuiet = (state: DaemonState, now: number) =>
  Effect.gen(function* () {
    if (state.prewarming || state.running.length > 0) return false;
    if (now - state.tracker.changedAt <= IDLE_MS) return false;
    if (!isMac) return true;
    const compiling = yield* compilersRunning;
    return !compiling;
  });

const restartWhenQuiet = (state: DaemonState, now: number) =>
  Effect.gen(function* () {
    if (!state.restartPending || state.restarting || !state.enabled) return;
    const quiet = yield* buildsQuiet(state, now);
    if (!quiet) return;
    state.restarting = true;
    yield* Console.log("warmbuild: restarting on the new version (no build is running)");
    yield* sendSignal(process.pid, "SIGTERM");
  });

const slotOwners = (slots: Readonly<SlotTable>) =>
  new Map(Object.entries(slots).map(([worktree, slot]) => [String(slot), worktree]));

const recordSlotBuilds = (state: DaemonState, changed: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const owners = slotOwners(state.slots);
    const builds = yield* readWorktreeBuilds(state.paths);
    for (const tag of changed) {
      const worktree = owners.get(tag);
      const build = state.slotTracker.slots.get(tag)?.build;
      if (worktree && build) builds[worktree] = build;
    }
    yield* writeWorktreeBuilds(state.paths, builds);
  });

const recordCounters = (state: DaemonState, now: number) =>
  Effect.gen(function* () {
    const stats = yield* readStats(state.paths);
    if (!stats) return;
    const before = state.tracker.last;
    const lastChanged = track(state.tracker, stats, now);
    if (lastChanged && state.tracker.last) yield* writeLastBuild(state.paths, state.tracker.last);
    const closed = closedBuild(before, state.tracker.last);
    if (closed) yield* rememberColdBuild(state.paths.store, closed);
    const changed = stats.tags ? trackSlots(state.slotTracker, stats.tags, now) : [];
    if (changed.length === 0) return;
    yield* recordSlotBuilds(state, changed);
  });

const watchRunningBuilds = (state: DaemonState) =>
  Effect.gen(function* () {
    if (!isMac) return;
    state.running = yield* runningXcodebuilds;
    if (!state.enabled) return;
    yield* watchBuilds({
      paths: state.paths,
      worktrees: state.worktrees,
      running: state.running,
      seenByPid: state.seen,
      slots: state.slots,
    });
  });

export const tick = (state: DaemonState) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    yield* enableOnceServing(state);
    yield* rescanWorktrees(state, now);
    yield* watchRunningBuilds(state);
    yield* checkForUpdate(state, now);
    yield* noticeNewBundle(state, now);
    yield* restartWhenQuiet(state, now);
    yield* recordCounters(state, now);
  }).pipe(
    Effect.catchCause((cause) => Console.error(`warmbuild: ${messageOf(Cause.squash(cause))}`)),
  );
