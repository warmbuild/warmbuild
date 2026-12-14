import { Effect } from "effect";
import type { DevPaths } from "../dev.ts";
import type { LastBuild } from "../builds/tracking.ts";
import type { SlotTable } from "../linked/worktree-slots.ts";
import type { WorktreeBuild } from "../builds/slot-tracking.ts";
import type { DiskUsage } from "../builds/disk-usage.ts";
import { estimatedSavedMs } from "@warmbuild/core/saved-line";
import { freeDiskBytes, isDiskLow, readSweepSummary } from "@warmbuild/cas/local-tier/gc";
import { summarize } from "../builds/tracking.ts";

const hitRateOf = (build: { readonly hits: number; readonly misses: number }) => {
  const lookups = build.hits + build.misses;
  return lookups === 0 ? 0 : build.hits / lookups;
};

const diskOf = (usage: DiskUsage | undefined, worktree: string) => {
  const measured = usage?.worktrees.find((entry) => entry.path === worktree);
  return measured ? { bytes: measured.bytes, derivedData: measured.derivedData } : null;
};

export const worktreeStatuses = (
  worktrees: ReadonlyArray<string>,
  builds: Readonly<Record<string, WorktreeBuild>>,
  slots: Readonly<SlotTable>,
  usage: DiskUsage | undefined,
) =>
  worktrees.map((worktree) => {
    const build = builds[worktree];
    return {
      path: worktree,
      counted: slots[worktree] !== undefined,
      lastBuild: build ? { ...build, hitRate: hitRateOf(build) } : null,
      disk: diskOf(usage, worktree),
    };
  });

export const localTierStatus = Effect.fn("localTierStatus")(function* (
  paths: DevPaths,
  usage: DiskUsage | undefined,
) {
  const sweep = yield* readSweepSummary(paths.store);
  const free = yield* freeDiskBytes(paths.store);
  const freeBytes = free ?? null;
  return {
    path: paths.store,
    bytes: usage?.localTierBytes ?? null,
    measuredAt: usage?.measuredAt ?? null,
    lastGcAt: sweep?.sweptAt ?? null,
    maxBytes: sweep?.maxBytes ?? null,
    freeBytes,
    lowDisk: isDiskLow(freeBytes),
  };
});

export const lastBuildStatus = (last: LastBuild, missCostMs: number) => {
  const summary = summarize(last.counters);
  return {
    startedAt: last.startedAt,
    endedAt: last.endedAt,
    ...summary,
    estimatedSavedMs: estimatedSavedMs(summary.hits, missCostMs),
  };
};
