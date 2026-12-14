import { statfs } from "node:fs/promises";
import { ByteSize, Clock, Effect, Option, Path, Schema } from "effect";
import { readJsonIfPresent, writeAtomic } from "@warmbuild/core/files";
import { planEviction, type TierFile, totalBytes } from "./eviction.ts";
import { FILE_CONCURRENCY, removeIfUnchanged, scanLocalTier } from "./files.ts";

const GIB = 1024 ** 3;
export const DEFAULT_MAX_BYTES = 10 * GIB;
export const DISK_RESERVE_BYTES = 10 * GIB;
export const SUMMARY_FILE = "gc.json";

export class InvalidSize extends Schema.TaggedError<InvalidSize>()("InvalidSize", {
  message: Schema.String,
}) {}

const SHORT_UNITS: Readonly<Record<string, string>> = { K: "KiB", M: "MiB", G: "GiB", T: "TiB" };
const BARE_BYTES = /^\s*\d+\s*$/;
const SHORT_SUFFIX = /^\s*(\d+(?:\.\d+)?)\s*([KMGT])\s*$/i;

const canonicalSize = (text: string) => {
  const short = SHORT_SUFFIX.exec(text);
  if (!short) return text;
  return `${short[1]}${SHORT_UNITS[short[2]!.toUpperCase()]}`;
};

export const parseSize = (text: string): number | undefined => {
  if (BARE_BYTES.test(text)) return Number(text);
  const size = ByteSize.fromString(canonicalSize(text));
  return Option.getOrUndefined(Option.map(size, ByteSize.toNumberUnsafe));
};

export const formatBytes = (bytes: number) =>
  ByteSize.format(ByteSize.bytes(Math.max(0, Math.round(bytes))), { precision: 1 });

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

export const isDiskLow = (freeBytes: number | null | undefined) =>
  freeBytes !== null && freeBytes !== undefined && freeBytes < DISK_RESERVE_BYTES;

// Effect's FileSystem has no statfs; node's is the one call that knows the free space.
export const freeDiskBytes = Effect.fn("freeDiskBytes")(function* (dir: string) {
  const stats = yield* Effect.option(Effect.tryPromise(() => statfs(dir)));
  return Option.getOrUndefined(Option.map(stats, (disk) => disk.bavail * disk.bsize));
});

export const SweepSummary = Schema.Struct({
  sweptAt: Schema.Number,
  bytes: Schema.Number,
  maxBytes: Schema.Number,
  freeBytes: Schema.NullOr(Schema.Number),
  evictedFiles: Schema.Number,
  evictedBytes: Schema.Number,
});
export type SweepSummary = typeof SweepSummary.Type;

export interface SweepOptions {
  readonly maxBytes: number;
  readonly reserveBytes?: number;
  readonly forget?: (hexes: ReadonlyArray<string>) => Effect.Effect<void>;
}

const objectNames = (files: ReadonlyArray<TierFile>) =>
  files.filter((file) => file.kind === "object").map((file) => file.name);

const writeSummary = (dir: string, summary: SweepSummary) =>
  Effect.gen(function* () {
    const paths = yield* Path.Path;
    yield* writeAtomic(paths.join(dir, SUMMARY_FILE), JSON.stringify(summary));
  }).pipe(Effect.ignore);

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
  const freeAfter = yield* freeDiskBytes(dir);
  const summary: SweepSummary = {
    sweptAt: now,
    bytes: totalBytes(files) - evictedBytes,
    maxBytes: options.maxBytes,
    freeBytes: freeAfter ?? null,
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
