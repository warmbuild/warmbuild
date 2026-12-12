import type { DevPaths } from "./dev.ts";
import type { ProjectScans } from "./linked-worktrees.ts";
import type { SeenBuild } from "./seen-builds.ts";
import type { SlotTable } from "./worktree-slots.ts";
import type { SlotTracker } from "./slot-tracking.ts";
import type { Tracker } from "./build-tracking.ts";
import type { IncludeScans } from "./local-includes.ts";
import type { RunningBuild } from "@warmbuild/xcode/local-builds";

export interface DaemonOptions {
  readonly url: string;
  readonly write: boolean;
}

export interface DaemonState {
  readonly paths: DevPaths;
  readonly options: DaemonOptions;
  readonly url: string;
  readonly bundle: string;
  enabled: boolean;
  scannedAt: number;
  readonly scans: ProjectScans;
  readonly includeScans: IncludeScans;
  worktrees: ReadonlyArray<string>;
  readonly seen: Map<number, SeenBuild>;
  running: ReadonlyArray<RunningBuild>;
  updating: boolean;
  updateCheckedAt: number;
  bundleCheckedAt: number;
  restartPending: boolean;
  restarting: boolean;
  slots: SlotTable;
  readonly slotTracker: SlotTracker;
  readonly tracker: Tracker;
  diskMeasuredAt: number;
}

export const initialState = (
  paths: DevPaths,
  options: DaemonOptions,
  url: string,
  bundle: string,
  now: number,
): DaemonState => ({
  paths,
  options,
  url,
  bundle,
  enabled: false,
  scannedAt: 0,
  scans: new Map(),
  includeScans: new Map(),
  worktrees: [],
  seen: new Map(),
  running: [],
  updating: false,
  updateCheckedAt: 0,
  bundleCheckedAt: now,
  restartPending: false,
  restarting: false,
  slots: {},
  slotTracker: { slots: new Map() },
  tracker: { changedAt: 0 },
  diskMeasuredAt: 0,
});
