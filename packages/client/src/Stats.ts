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
  // Requests of reads and of uploads, the time they took added up, and the time during which at
  // least one read was in flight: bytesDown over readBusyMs is what the link to the API gave.
  "readRequests",
  "readMs",
  "readBusyMs",
  "uploadRequests",
  "uploadMs",
  // httpFailures by reason (Transport.ts's FailureReason).
  "failedNetwork",
  "failedToken",
  "failedKey",
  "failedAccount",
  "failedServer",
  "bytesDown",
  "bytesUp",
  "verifyFailures",
  "lostWrites",
  // Writes the server refused for a session that may write: the account's storage quota is used
  // up, so the cache stops learning until it frees.
  "deniedWrites",
  "deferred",
  // Entries the preload brought before Xcode asked, and the time it took.
  "preloadedEntries",
  "preloadMs",
  "errors",
] as const;
export type StatName = (typeof statNames)[number];

// Why a request to Warmbuild failed (TransportError's reason), as `status` counts them: the
// network (offline, timed out), the token (none, expired, revoked), a key or body the server
// rejected (BadBatch), the account (not approved, quota used up, Warmbuild switched off) or the
// server (an error answer, or one this client cannot read).
export const FailureReason = Schema.Literals(["network", "token", "key", "account", "server"]);
export type FailureReason = typeof FailureReason.Type;

const FAILURE_STATS = {
  network: "failedNetwork",
  token: "failedToken",
  key: "failedKey",
  account: "failedAccount",
  server: "failedServer",
} as const satisfies Record<FailureReason, StatName>;

// The counter for a failed request. Every error Transport.ts makes on the batch path carries a
// reason; one without (a transport that does not classify) counts as the server's.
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
