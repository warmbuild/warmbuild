import { Context, Layer } from "effect";

export const statNames = [
  "casGets",
  "casLocalHits",
  "casRemoteHits",
  "casMisses",
  "casPuts",
  "kvGets",
  "kvLocalHits",
  "kvRemoteHits",
  "kvMisses",
  "kvPuts",
  "remoteReads",
  "remoteWrites",
  "httpRequests",
  "httpFailures",
  // Requests of reads and of uploads, the time they took added up, and the time during which at
  // least one read was in flight: bytesDown over readBusyMs is what the link to the API gave.
  "readRequests",
  "readMs",
  "readBusyMs",
  "uploadRequests",
  "uploadMs",
  "bytesDown",
  "bytesUp",
  "verifyFailures",
  "lostWrites",
  "deferred",
  // Entries the preload brought before Xcode asked, and the time it took.
  "preloadedEntries",
  "preloadMs",
  "errors",
] as const;
export type StatName = (typeof statNames)[number];

export const zeroCounters = (): Record<StatName, number> =>
  Object.fromEntries(statNames.map((name) => [name, 0])) as Record<StatName, number>;
export interface TagCounters {
  hits: number;
  misses: number;
}

export class Stats extends Context.Service<
  Stats,
  {
    readonly add: (name: StatName, amount?: number) => void;
    readonly snapshot: () => Record<StatName, number>;
    // Key lookups per extra socket (a developer's Mac gives each worktree its own), by its tag.
    readonly lookup: (tag: string, hit: boolean) => void;
    readonly tags: () => Record<string, TagCounters>;
  }
>()("warmbuild/Stats") {
  static readonly layer = Layer.sync(Stats, () => {
    const counters = zeroCounters();
    const tags: Record<string, TagCounters> = {};
    return {
      add: (name, amount = 1) => {
        counters[name] += amount;
      },
      snapshot: () => ({ ...counters }),
      lookup: (tag, hit) => {
        tags[tag] ??= { hits: 0, misses: 0 };
        const counted = tags[tag];
        if (hit) counted.hits += 1;
        else counted.misses += 1;
      },
      tags: () => {
        const copies = Object.entries(tags).map(([tag, counted]) => [tag, { ...counted }]);
        return Object.fromEntries(copies);
      },
    };
  });
}
