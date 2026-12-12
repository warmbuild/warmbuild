import { Order, Array as Arr } from "effect";

const LOW_WATER = 0.8;
const MIN_EVICTION_AGE_MS = 10 * 60_000;

export type TierKind = "object" | "entry" | "scratch";

export interface TierFile {
  readonly path: string;
  readonly name: string;
  readonly kind: TierKind;
  readonly bytes: number;
  readonly usedAt: number;
}

export interface EvictionLimits {
  readonly maxBytes: number;
  readonly freeBytes: number | undefined;
  readonly reserveBytes: number;
  readonly now: number;
}

export const totalBytes = (files: ReadonlyArray<TierFile>) =>
  files.reduce((sum, file) => sum + file.bytes, 0);

const diskShortfall = (limits: EvictionLimits) =>
  limits.freeBytes === undefined ? 0 : Math.max(0, limits.reserveBytes - limits.freeBytes);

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
