import { Context, Layer, Schema } from "effect";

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
  "readRequests",
  "readMs",
  "readBusyMs",
  "uploadRequests",
  "uploadMs",
  "failedNetwork",
  "failedToken",
  "failedKey",
  "failedAccount",
  "failedServer",
  "bytesDown",
  "bytesUp",
  "verifyFailures",
  "lostWrites",
  "deniedWrites",
  "deferred",
  "preloadedEntries",
  "preloadMs",
  "errors",
] as const;
export type StatName = (typeof statNames)[number];

export const FailureReason = Schema.Literals(["network", "token", "key", "account", "server"]);
export type FailureReason = typeof FailureReason.Type;

const FAILURE_STATS = {
  network: "failedNetwork",
  token: "failedToken",
  key: "failedKey",
  account: "failedAccount",
  server: "failedServer",
} as const satisfies Record<FailureReason, StatName>;

export const failureStat = (reason: FailureReason | undefined): StatName =>
  FAILURE_STATS[reason ?? "server"];

export const failedRequests = (counters: Readonly<Record<StatName, number>>) => ({
  network: counters.failedNetwork,
  token: counters.failedToken,
  key: counters.failedKey,
  account: counters.failedAccount,
  server: counters.failedServer,
});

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
