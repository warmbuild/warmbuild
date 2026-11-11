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

export class Stats extends Context.Service<
  Stats,
  {
    readonly add: (name: StatName, n?: number) => void;
    readonly snapshot: () => Record<StatName, number>;
  }
>()("warmbuild/Stats") {
  static readonly layer = Layer.sync(Stats, () => {
    const counters = Object.fromEntries(statNames.map((n) => [n, 0])) as Record<StatName, number>;
    return {
      add: (name, n = 1) => {
        counters[name] += n;
      },
      snapshot: () => ({ ...counters }),
    };
  });
}
