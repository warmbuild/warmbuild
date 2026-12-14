import { resolve } from "node:path";
import { Clock, Effect } from "effect";
import { type DevPaths } from "../dev.ts";
import { readSeenBuilds, type SeenBuild, writeSeenBuilds } from "../builds/seen-builds.ts";
import { readWorktreeBuilds } from "../builds/slot-tracking.ts";
import { type SlotTable } from "../linked/worktree-slots.ts";
import { linkSourceRoot } from "@warmbuild/xcode/flags";
import { type RunningBuild, worktreeOfBuild } from "@warmbuild/xcode/local-builds";

const SEEN_BUILDS_KEPT = 40;

export interface BuildWatch {
  readonly paths: DevPaths;
  readonly worktrees: ReadonlyArray<string>;
  readonly running: ReadonlyArray<RunningBuild>;
  readonly seenByPid: Map<number, SeenBuild>;
  readonly slots: Readonly<SlotTable>;
}

const askedTheCacheDuring = (
  build: SeenBuild,
  builds: Readonly<Record<string, { readonly endedAt: number }>>,
  slots: Readonly<SlotTable>,
) => {
  const counted = build.worktree !== undefined && slots[build.worktree] !== undefined;
  if (!counted) return undefined;
  const last = builds[build.worktree];
  return last !== undefined && last.endedAt >= build.startedAt;
};

const finishGoneBuilds = (watch: BuildWatch, now: number) =>
  Effect.gen(function* () {
    const runningPids = new Set(watch.running.map((build) => build.pid));
    const gone = [...watch.seenByPid.values()].filter((build) => !runningPids.has(build.pid));
    if (gone.length === 0) return [];
    const builds = yield* readWorktreeBuilds(watch.paths);
    for (const build of gone) watch.seenByPid.delete(build.pid);
    return gone.map((build): SeenBuild => ({
      ...build,
      endedAt: now,
      asked: askedTheCacheDuring(build, builds, watch.slots),
    }));
  });

const absoluteDerivedData = (build: RunningBuild) =>
  build.derivedData && build.cwd ? resolve(build.cwd, build.derivedData) : build.derivedData;

const recordNewBuilds = (watch: BuildWatch, now: number) => {
  const started = watch.running.filter((build) => !watch.seenByPid.has(build.pid));
  let newestWorktree: string | undefined;
  for (const build of started) {
    const worktree = worktreeOfBuild(build, watch.worktrees);
    watch.seenByPid.set(build.pid, {
      pid: build.pid,
      worktree,
      project: build.project,
      derivedData: absoluteDerivedData(build),
      xcconfigEnv: build.xcconfigEnv,
      settingsInArgs: build.settingsInArgs,
      startedAt: now,
    });
    newestWorktree = worktree ?? newestWorktree;
  }
  return { started: started.length, newestWorktree };
};

export const watchBuilds = (watch: BuildWatch) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const finished = yield* finishGoneBuilds(watch, now);
    const { started, newestWorktree } = recordNewBuilds(watch, now);
    if (newestWorktree && !/\s/.test(newestWorktree)) yield* linkSourceRoot(newestWorktree);
    if (started === 0 && finished.length === 0) return;
    const seen = yield* readSeenBuilds(watch.paths);
    const kept = seen.filter((build) => build.endedAt !== undefined);
    const all = [...kept, ...finished, ...watch.seenByPid.values()].slice(-SEEN_BUILDS_KEPT);
    yield* writeSeenBuilds(watch.paths, all);
  });
