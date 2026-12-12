import { join } from "node:path";
import { Array as Arr, Effect, Record, Schema } from "effect";
import { type DevPaths, readSeenBuilds, userHome } from "./dev.ts";
import { namesIn, readJsonIfPresent, readTextIfPresent, writeAtomic } from "@warmbuild/core/files";
import { outputIfSucceeds, runCommand } from "@warmbuild/core/run-command";
import { worktreeOf } from "@warmbuild/xcode/worktrees";

// What the cache and the worktrees cost on disk: the local tier (the server's store, shared by
// every worktree) and each worktree's DerivedData. Measuring takes `du` over many large folders,
// seconds to minutes on a Mac with tens of worktrees, so the daemon measures in the background
// and `status` reads the last result.

// Numbers that move with builds, not by the second; a measurement costs disk reads.
export const DISK_MEASURE_EVERY_MS = 10 * 60_000;
// du over tens of DerivedData folders on a busy Mac; a measurement that takes longer is dropped.
const DU_TIMEOUT = "5 minutes";
// du -k counts in KiB.
const KIB = 1024;

const WorktreeDisk = Schema.Struct({
  path: Schema.String,
  // The worktree's DerivedData folders together; one folder two worktrees build into counts for
  // both.
  bytes: Schema.Number,
  derivedData: Schema.Array(Schema.String),
});

export const DiskUsage = Schema.Struct({
  measuredAt: Schema.Number,
  // ~/.warmbuild/store; null when du could not read it.
  localTierBytes: Schema.NullOr(Schema.Number),
  worktrees: Schema.Array(WorktreeDisk),
});
export type DiskUsage = typeof DiskUsage.Type;

export const diskUsagePath = (paths: DevPaths) => join(paths.home, "disk-usage.json");

export const readDiskUsage = (paths: DevPaths) =>
  readJsonIfPresent(diskUsagePath(paths), DiskUsage);

// ---- Pure steps

const DU_LINE = /^(\d+)\t(.+)$/;

// `du -sk a b …`: each folder's size in bytes, by path.
export const parseDu = (output: string): Readonly<Record<string, number>> =>
  Object.fromEntries(
    output.split("\n").flatMap((line) => {
      const match = DU_LINE.exec(line);
      return match ? [[match[2]!, Number(match[1]) * KIB] as const] : [];
    }),
  );

const XML_ENTITIES: Readonly<Record<string, string>> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&apos;": "'",
};

const WORKSPACE_PATH = /<key>WorkspacePath<\/key>\s*<string>([^<]*)<\/string>/;

// The project or workspace a DerivedData folder belongs to, from its info.plist (XML).
export const workspacePathOf = (plist: string): string | undefined => {
  const match = WORKSPACE_PATH.exec(plist);
  if (!match) return undefined;
  return match[1]!.replace(/&(amp|lt|gt|quot|apos);/g, (entity) => XML_ENTITIES[entity]!);
};

export interface DerivedDataFolder {
  readonly folder: string;
  // The worktree the folder's builds came from.
  readonly worktree: string;
}

// Each worktree's DerivedData folders, each once.
export const foldersByWorktree = (
  worktrees: ReadonlyArray<string>,
  folders: ReadonlyArray<DerivedDataFolder>,
): Readonly<Record<string, ReadonlyArray<string>>> => {
  const grouped = Arr.groupBy(folders, (found) => found.worktree);
  const named = Record.map(grouped, (group) => Arr.dedupe(group.map((found) => found.folder)));
  return Object.fromEntries(worktrees.map((worktree) => [worktree, named[worktree] ?? []]));
};

const sumOf = (sizes: Readonly<Record<string, number>>, folders: ReadonlyArray<string>) =>
  folders.reduce((total, folder) => total + (sizes[folder] ?? 0), 0);

export const diskUsageOf = (
  measuredAt: number,
  store: string,
  byWorktree: Readonly<Record<string, ReadonlyArray<string>>>,
  sizes: Readonly<Record<string, number>>,
): DiskUsage => ({
  measuredAt,
  localTierBytes: sizes[store] ?? null,
  worktrees: Object.entries(byWorktree).map(([path, folders]) => ({
    path,
    bytes: sumOf(sizes, folders),
    derivedData: [...folders],
  })),
});

// ---- Finding the folders

// Xcode's default DerivedData, where builds without -derivedDataPath go.
const xcodeDerivedData = Effect.map(userHome, (home) =>
  join(home, "Library/Developer/Xcode/DerivedData"),
);

// Xcode writes info.plist as XML; a binary one (written by another tool) is converted by plutil,
// which only macOS has.
const plistText = (file: string) =>
  Effect.gen(function* () {
    const text = yield* readTextIfPresent(file);
    if (text === undefined || !text.startsWith("bplist")) return text;
    return yield* outputIfSucceeds("/usr/bin/plutil", ["-convert", "xml1", "-o", "-", file]);
  });

const defaultFolderOf = (root: string, name: string, worktrees: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const folder = join(root, name);
    const plist = yield* plistText(join(folder, "info.plist"));
    const workspace = plist === undefined ? undefined : workspacePathOf(plist);
    const worktree = workspace === undefined ? undefined : worktreeOf(workspace, worktrees);
    return worktree === undefined ? [] : [{ folder, worktree }];
  });

// Folders in Xcode's default DerivedData whose project is in one of the worktrees.
const defaultFolders = (worktrees: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const root = yield* xcodeDerivedData;
    const names = yield* namesIn(root);
    const found = yield* Effect.forEach(names, (name) => defaultFolderOf(root, name, worktrees));
    return found.flat();
  });

// Folders builds named with -derivedDataPath, as the daemon saw them start.
const seenFolders = (paths: DevPaths, worktrees: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const builds = yield* readSeenBuilds(paths);
    return builds.flatMap((build): ReadonlyArray<DerivedDataFolder> => {
      const known = build.worktree !== undefined && worktrees.includes(build.worktree);
      if (!known || build.derivedData === undefined) return [];
      return [{ folder: build.derivedData, worktree: build.worktree! }];
    });
  });

// ---- Measuring

// du prints what it could read and exits 1 for a folder that is gone: its output still counts.
const folderSizes = (folders: ReadonlyArray<string>) =>
  runCommand("du", ["-sk", ...folders], { timeout: DU_TIMEOUT }).pipe(
    Effect.map((result) => parseDu(result.stdout)),
  );

export const measureDiskUsage = Effect.fn("measureDiskUsage")(function* (
  paths: DevPaths,
  worktrees: ReadonlyArray<string>,
  now: number,
) {
  const found = [...(yield* defaultFolders(worktrees)), ...(yield* seenFolders(paths, worktrees))];
  const byWorktree = foldersByWorktree(worktrees, found);
  const folders = Arr.dedupe(Object.values(byWorktree).flat());
  const sizes = yield* folderSizes([paths.store, ...folders]);
  const usage = diskUsageOf(now, paths.store, byWorktree, sizes);
  yield* writeAtomic(diskUsagePath(paths), JSON.stringify(usage));
  return usage;
});
