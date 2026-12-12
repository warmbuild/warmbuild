import type { DevPaths, ProjectScans, SeenBuild, SlotTable, SlotTracker, Tracker } from "./dev.ts";
import type { IncludeScans } from "./project-include.ts";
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
