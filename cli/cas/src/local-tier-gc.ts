import { statfs } from "node:fs/promises";
import {
  ByteSize,
  Clock,
  Effect,
  FileSystem,
  Option,
  Order,
  Array as Arr,
  Path,
  Ref,
  Schema,
} from "effect";
import { readJsonIfPresent, writeAtomic } from "@warmbuild/core/files";
import { BLOBS, ENTRIES, HANDOFFS, LocalStore, OBJECTS, TEMPORARY } from "./local-store.ts";

// Keeps Warmbuild's own local tier (obj, kv, blob and the handoff files) under a size cap, evicting
// the least recently used files first, and warns before the disk runs out. It never touches
// anything outside the tier's directory: Xcode's DerivedData is not ours to delete.
//
// The cache server's requests only note what they used, in memory (LocalStore.takeAccessed);
// a background sweep marks those files as used and evicts. A file removed while a request reads
// it is a local miss, never a broken read: the request falls back to the remote cache.

const GIB = 1024 ** 3;
// Several full builds of a large app, and still a small share of a 256 GB Mac's disk.
export const DEFAULT_MAX_BYTES = 10 * GIB;
// An over-cap sweep stops at this share of the cap, so the next builds do not sweep again at once.
const LOW_WATER = 0.8;
// Below this much free disk the sweep shrinks the tier further and warns: one Xcode build needs
// a few GB, and macOS slows down near a full disk.
export const DISK_RESERVE_BYTES = 10 * GIB;
// Files used within this window are never evicted: a running build still reads what it just
// wrote or fetched, and an entry's upload still needs its objects.
const MIN_EVICTION_AGE_MS = 10 * 60_000;
// The sweeper wakes this often to mark used files and look at the disk.
const TICK = "1 minute";
// A sweep scans every file of the tier; without pressure once an hour is enough.
const SWEEP_INTERVAL_MS = 60 * 60_000;
// After writing this share of the cap since the last sweep, sweep without waiting for the hour.
const SWEEP_AFTER_WRITTEN_SHARE = 0.1;
// With the disk low, sweep at most this often: what is left is recent, rescanning frees nothing.
const LOW_DISK_SWEEP_INTERVAL_MS = 5 * 60_000;
// Files stat'ed, marked or removed at once: keeps the disk busy without starving a build.
const FILE_CONCURRENCY = 16;
// The last sweep's numbers, for `warmbuild status`.
export const SUMMARY_FILE = "gc.json";

// ---- Sizes

export class InvalidSize extends Schema.TaggedError<InvalidSize>()("InvalidSize", {
  message: Schema.String,
}) {}

// `du -h` style suffixes, read as binary units.
const SHORT_UNITS: Readonly<Record<string, string>> = { K: "KiB", M: "MiB", G: "GiB", T: "TiB" };
const BARE_BYTES = /^\s*\d+\s*$/;
const SHORT_SUFFIX = /^\s*(\d+(?:\.\d+)?)\s*([KMGT])\s*$/i;

const canonicalSize = (text: string) => {
  const short = SHORT_SUFFIX.exec(text);
  if (!short) return text;
  return `${short[1]}${SHORT_UNITS[short[2]!.toUpperCase()]}`;
};

// "20G", "512MiB", "10 GB" or plain bytes; undefined for anything else.
export const parseSize = (text: string): number | undefined => {
  if (BARE_BYTES.test(text)) return Number(text);
  const size = ByteSize.fromString(canonicalSize(text));
  return Option.getOrUndefined(Option.map(size, ByteSize.toNumberUnsafe));
};

export const formatBytes = (bytes: number) =>
  ByteSize.format(ByteSize.bytes(Math.max(0, Math.round(bytes))), { precision: 1 });

// The cap from the first setting given (a flag, config.json, the environment), else the default.
export const maxBytesFrom = Effect.fn("maxBytesFrom")(function* (
  settings: ReadonlyArray<string | undefined>,
) {
  const setting = settings.find((value) => value !== undefined);
  if (setting === undefined) return DEFAULT_MAX_BYTES;
  const bytes = parseSize(setting);
  if (bytes !== undefined && bytes > 0) return bytes;
  return yield* new InvalidSize({
    message: `not a size: ${JSON.stringify(setting)} (for example 20G, 512MiB or 10 GB)`,
  });
});

// ---- Planning

// Objects and entries are the cache; handoff and temporary files are leftovers once they are old.
export type TierKind = "object" | "entry" | "scratch";

export interface TierFile {
  readonly path: string;
  readonly name: string;
  readonly kind: TierKind;
  readonly bytes: number;
  // The modification time: the last write, or the last use the sweep marked.
  readonly usedAt: number;
}

export interface EvictionLimits {
  readonly maxBytes: number;
  readonly freeBytes: number | undefined;
  // The free space the sweep makes room for (DISK_RESERVE_BYTES outside tests).
  readonly reserveBytes: number;
  readonly now: number;
}

const totalBytes = (files: ReadonlyArray<TierFile>) =>
  files.reduce((sum, file) => sum + file.bytes, 0);

const diskShortfall = (limits: EvictionLimits) =>
  limits.freeBytes === undefined ? 0 : Math.max(0, limits.reserveBytes - limits.freeBytes);

export const isDiskLow = (freeBytes: number | null | undefined) =>
  freeBytes !== null && freeBytes !== undefined && freeBytes < DISK_RESERVE_BYTES;

// What the cache may keep: everything while under the cap with disk to spare; else the
// low-water share of the cap, less what the disk is short of its reserve.
export const targetBytes = (cachedBytes: number, limits: EvictionLimits) => {
  const shortfall = diskShortfall(limits);
  const capped = cachedBytes > limits.maxBytes ? limits.maxBytes * LOW_WATER : cachedBytes;
  return Math.max(0, capped - shortfall);
};

const isEvictable = (file: TierFile, now: number) => now - file.usedAt >= MIN_EVICTION_AGE_MS;

const leastRecentlyUsedFirst = Order.mapInput(Order.Number, (file: TierFile) => file.usedAt);

const takeUntilFreed = (oldestFirst: ReadonlyArray<TierFile>, bytesToFree: number) => {
  const taken: Array<TierFile> = [];
  let freed = 0;
  for (const file of oldestFirst) {
    if (freed >= bytesToFree) break;
    taken.push(file);
    freed += file.bytes;
  }
  return taken;
};

// The files to remove: old scratch files always, then cached files, least recently used first,
// until the cache is down to its target. Files used recently are kept whatever the size.
export const planEviction = (
  files: ReadonlyArray<TierFile>,
  limits: EvictionLimits,
): ReadonlyArray<TierFile> => {
  const scratch = files.filter((file) => file.kind === "scratch" && isEvictable(file, limits.now));
  const cached = files.filter((file) => file.kind !== "scratch");
  const freedByScratch = totalBytes(scratch);
  const freeBytes = limits.freeBytes === undefined ? undefined : limits.freeBytes + freedByScratch;
  const cachedBytes = totalBytes(cached);
  const target = targetBytes(cachedBytes, { ...limits, freeBytes });
  const candidates = cached.filter((file) => isEvictable(file, limits.now));
  const oldestFirst = Arr.sort(candidates, leastRecentlyUsedFirst);
  return [...scratch, ...takeUntilFreed(oldestFirst, cachedBytes - target)];
};

export interface SweepSignals {
  readonly now: number;
  readonly lastSweepAt: number;
  readonly writtenSinceSweep: number;
  readonly freeBytes: number | undefined;
  readonly maxBytes: number;
}

// Hourly; sooner after a large fill; every few minutes while the disk is low.
export const sweepDue = (signals: SweepSignals) => {
  const elapsed = signals.now - signals.lastSweepAt;
  if (elapsed >= SWEEP_INTERVAL_MS) return true;
  if (signals.writtenSinceSweep >= signals.maxBytes * SWEEP_AFTER_WRITTEN_SHARE) return true;
  return isDiskLow(signals.freeBytes) && elapsed >= LOW_DISK_SWEEP_INTERVAL_MS;
};

// ---- The file system

const DIRECTORY_KINDS: ReadonlyArray<readonly [string, TierKind]> = [
  [OBJECTS, "object"],
  [ENTRIES, "entry"],
  // The sources of handoff clones: cache like the objects, and forgotten like them.
  [BLOBS, "object"],
  [HANDOFFS, "scratch"],
  [TEMPORARY, "scratch"],
];

const modifiedAt = (info: FileSystem.File.Info) =>
  Option.getOrElse(
    Option.map(info.mtime, (date) => date.getTime()),
    () => 0,
  );

// Effect's FileSystem has no statfs; node's is the one call that knows the free space.
export const freeDiskBytes = Effect.fn("freeDiskBytes")(function* (dir: string) {
  const stats = yield* Effect.option(Effect.tryPromise(() => statfs(dir)));
  return Option.getOrUndefined(Option.map(stats, (disk) => disk.bavail * disk.bsize));
});

const statFile = (directory: string, name: string, kind: TierKind) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    const path = paths.join(directory, name);
    const info = yield* fileSystem.stat(path);
    const file: TierFile = {
      path,
      name,
      kind,
      bytes: Number(info.size),
      usedAt: modifiedAt(info),
    };
    return file;
  }).pipe(Effect.option);

const scanDirectory = (directory: string, kind: TierKind) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const names = yield* fileSystem.readDirectory(directory).pipe(Effect.orElseSucceed(() => []));
    const files = yield* Effect.forEach(names, (name) => statFile(directory, name, kind), {
      concurrency: FILE_CONCURRENCY,
    });
    return Arr.getSomes(files);
  });

export const scanLocalTier = Effect.fn("scanLocalTier")(function* (dir: string) {
  const paths = yield* Path.Path;
  const scanned = yield* Effect.forEach(DIRECTORY_KINDS, ([subdirectory, kind]) =>
    scanDirectory(paths.join(dir, subdirectory), kind),
  );
  return Arr.flatten(scanned);
});

// Marks files as just used: their modification time is what the next sweep orders by. A file
// removed meanwhile is skipped.
export const markUsed = Effect.fn("markUsed")(function* (
  filePaths: ReadonlyArray<string>,
  now: number,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const time = new Date(now);
  yield* Effect.forEach(filePaths, (path) => Effect.ignore(fileSystem.utimes(path, time, time)), {
    concurrency: FILE_CONCURRENCY,
    discard: true,
  });
});

// Removes a file only while it is the one the scan saw: a put or a use since then keeps it.
const removeIfUnchanged = (file: TierFile) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const info = yield* Effect.option(fileSystem.stat(file.path));
    if (Option.isNone(info) || modifiedAt(info.value) !== file.usedAt) return undefined;
    const removed = yield* Effect.option(fileSystem.remove(file.path));
    return Option.isSome(removed) ? file : undefined;
  });

// ---- Sweeping

export const SweepSummary = Schema.Struct({
  sweptAt: Schema.Number,
  // The tier's size after the sweep.
  bytes: Schema.Number,
  maxBytes: Schema.Number,
  freeBytes: Schema.NullOr(Schema.Number),
  evictedFiles: Schema.Number,
  evictedBytes: Schema.Number,
});
export type SweepSummary = typeof SweepSummary.Type;

export interface SweepOptions {
  readonly maxBytes: number;
  // Defaults to DISK_RESERVE_BYTES.
  readonly reserveBytes?: number;
  // Told which objects go before they are removed (the server's LocalStore.forget).
  readonly forget?: (hexes: ReadonlyArray<string>) => Effect.Effect<void>;
}

const objectNames = (files: ReadonlyArray<TierFile>) =>
  files.filter((file) => file.kind === "object").map((file) => file.name);

const writeSummary = (dir: string, summary: SweepSummary) =>
  Effect.gen(function* () {
    const paths = yield* Path.Path;
    yield* writeAtomic(paths.join(dir, SUMMARY_FILE), JSON.stringify(summary));
  }).pipe(Effect.ignore);

// One sweep of the tier in `dir`: evicts what the cap and the disk ask for, records the result.
export const collectGarbage = Effect.fn("collectGarbage")(function* (
  dir: string,
  options: SweepOptions,
) {
  const now = yield* Clock.currentTimeMillis;
  const files = yield* scanLocalTier(dir);
  const freeBefore = yield* freeDiskBytes(dir);
  const plan = planEviction(files, {
    maxBytes: options.maxBytes,
    freeBytes: freeBefore,
    reserveBytes: options.reserveBytes ?? DISK_RESERVE_BYTES,
    now,
  });
  if (options.forget) yield* options.forget(objectNames(plan));
  const outcomes = yield* Effect.forEach(plan, removeIfUnchanged, {
    concurrency: FILE_CONCURRENCY,
  });
  const evicted = outcomes.filter((file): file is TierFile => file !== undefined);
  const evictedBytes = totalBytes(evicted);
  const summary: SweepSummary = {
    sweptAt: now,
    bytes: totalBytes(files) - evictedBytes,
    maxBytes: options.maxBytes,
    freeBytes: (yield* freeDiskBytes(dir)) ?? null,
    evictedFiles: evicted.length,
    evictedBytes,
  };
  yield* writeSummary(dir, summary);
  return summary;
});

export const readSweepSummary = Effect.fn("readSweepSummary")(function* (dir: string) {
  const paths = yield* Path.Path;
  return yield* readJsonIfPresent(paths.join(dir, SUMMARY_FILE), SweepSummary);
});

export const lowDiskWarning = (freeBytes: number) =>
  `only ${formatBytes(freeBytes)} free on the disk: Warmbuild keeps its local tier small, but ` +
  "Xcode's DerivedData of old worktrees is not its to delete (remove those you no longer build)";

const fileCount = (count: number) => `${count} file${count === 1 ? "" : "s"}`;

export const sweepLine = (summary: SweepSummary) => {
  const evicted =
    summary.evictedFiles > 0
      ? `, removed ${fileCount(summary.evictedFiles)} (${formatBytes(summary.evictedBytes)})`
      : "";
  return `local tier ${formatBytes(summary.bytes)} of ${formatBytes(summary.maxBytes)}${evicted}`;
};

interface SweeperState {
  readonly lastSweepAt: number;
  readonly writtenAtSweep: number;
}

const logSweep = (summary: SweepSummary) =>
  Effect.gen(function* () {
    if (summary.evictedFiles > 0) yield* Effect.logInfo(`warmbuild: ${sweepLine(summary)}`);
    if (isDiskLow(summary.freeBytes)) {
      yield* Effect.logWarning(`warmbuild: ${lowDiskWarning(summary.freeBytes!)}`);
    }
  });

const sweeperTick = (maxBytes: number, state: Ref.Ref<SweeperState>) =>
  Effect.gen(function* () {
    const local = yield* LocalStore;
    const now = yield* Clock.currentTimeMillis;
    yield* markUsed(yield* local.takeAccessed, now);
    const written = yield* local.writtenBytes;
    const freeBytes = yield* freeDiskBytes(local.dir);
    const last = yield* Ref.get(state);
    const signals = {
      now,
      lastSweepAt: last.lastSweepAt,
      writtenSinceSweep: written - last.writtenAtSweep,
      freeBytes,
      maxBytes,
    };
    if (!sweepDue(signals)) return;
    const summary = yield* collectGarbage(local.dir, { maxBytes, forget: local.forget });
    yield* Ref.set(state, { lastSweepAt: now, writtenAtSweep: written });
    yield* logSweep(summary);
  }).pipe(
    Effect.catchCause((cause) => Effect.logWarning("warmbuild: local tier sweep failed", cause)),
  );

// The cache server's background sweep: every minute it marks what requests used, and sweeps when
// one is due. The first sweep comes a minute after the start, so it never delays the first build.
export const sweepLocalTier = Effect.fn("sweepLocalTier")(function* (maxBytes: number) {
  const state = yield* Ref.make<SweeperState>({ lastSweepAt: 0, writtenAtSweep: 0 });
  yield* Effect.forever(Effect.andThen(Effect.sleep(TICK), sweeperTick(maxBytes, state)));
});
