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
  "kvBundleHits",
  "kvMisses",
  "kvPuts",
  "remoteReads",
  "remoteWrites",
  "httpRequests",
  "httpFailures",
  "bytesDown",
  "bytesUp",
  "verifyFailures",
  "lostWrites",
  "deferred",
  "bundlesWritten",
  "errors",
] as const;
export type StatName = (typeof statNames)[number];
export interface TagCounters {
  hits: number;
  misses: number;
}

export class Stats extends Context.Service<
  Stats,
  {
    readonly add: (name: StatName, n?: number) => void;
    readonly snapshot: () => Record<StatName, number>;
    // Key lookups per extra socket (a developer's Mac gives each worktree its own), by its tag.
    readonly lookup: (tag: string, hit: boolean) => void;
    readonly tags: () => Record<string, TagCounters>;
  }
>()("warmbuild/Stats") {
  static readonly layer = Layer.sync(Stats, () => {
    const counters = Object.fromEntries(statNames.map((n) => [n, 0])) as Record<StatName, number>;
    const tags: Record<string, TagCounters> = {};
    return {
      add: (name, n = 1) => {
        counters[name] += n;
      },
      snapshot: () => ({ ...counters }),
      lookup: (tag, hit) => {
        const t = (tags[tag] ??= { hits: 0, misses: 0 });
        if (hit) t.hits++;
        else t.misses++;
      },
      tags: () => Object.fromEntries(Object.entries(tags).map(([k, v]) => [k, { ...v }])),
    };
  });
}
