import { Effect } from "effect";
import type { DevPaths } from "./dev.ts";
import type { LastBuild } from "./build-tracking.ts";
import type { SlotTable } from "./worktree-slots.ts";
import type { WorktreeBuild } from "./slot-tracking.ts";
import type { DiskUsage } from "./disk-usage.ts";
import { estimatedSavedMs } from "@warmbuild/core/saved-line";
import { freeDiskBytes, isDiskLow, readSweepSummary } from "@warmbuild/cas/local-tier-gc";
import { summarize } from "./build-tracking.ts";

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

export const localTierStatus = (paths: DevPaths, usage: DiskUsage | undefined) =>
  Effect.gen(function* () {
    const sweep = yield* readSweepSummary(paths.store);
    const freeBytes = (yield* freeDiskBytes(paths.store)) ?? null;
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
