import { describe, expect, it } from "@effect/vitest";
import { statNames } from "@warmbuild/cas/stats";
import { closedBuild, IDLE_MS, summarize, track, type Tracker } from "../../src/builds/tracking.ts";

const counters = (values: Partial<Record<(typeof statNames)[number], number>>) =>
  Object.fromEntries(statNames.map((n) => [n, values[n] ?? 0])) as Record<
    (typeof statNames)[number],
    number
  >;

describe("last build", () => {
  it("splits the server's running totals into builds at a quiet gap", () => {
    const t: Tracker = { changedAt: 0 };
    let now = 1_000_000;
    track(t, counters({ kvRemoteHits: 5, kvMisses: 5 }), now);
    now += 2000;
    expect(track(t, counters({ kvRemoteHits: 5, kvMisses: 5 }), now)).toBe(false);
    now += 2000;
    track(t, counters({ kvRemoteHits: 50, kvMisses: 6, bytesDown: 3e6 }), now);
    now += 2000;
    track(t, counters({ kvRemoteHits: 90, kvLocalHits: 10, kvMisses: 10, bytesDown: 5e6 }), now);
    expect(summarize(t.last!.counters)).toMatchObject({
      hits: 95,
      misses: 5,
      remoteHits: 85,
      localHits: 10,
      mbDown: 5,
    });
    now += IDLE_MS + 5000;
    track(t, counters({ kvRemoteHits: 90, kvLocalHits: 30, kvMisses: 10, bytesDown: 5e6 }), now);
    expect(summarize(t.last!.counters)).toMatchObject({
      hits: 20,
      misses: 0,
      hitRate: 1,
      mbDown: 0,
    });
    expect(t.last!.startedAt).toBe(now);
  });

  it("hands over the build a quiet gap closed, from its first lookup to its last", () => {
    const t: Tracker = { changedAt: 0 };
    track(t, counters({}), 1_000);
    track(t, counters({ kvMisses: 40 }), 2_000);
    track(t, counters({ kvMisses: 100, kvLocalHits: 2 }), 12_000);
    const before = t.last;
    track(t, counters({ kvMisses: 100, kvLocalHits: 3 }), 14_000);
    expect(closedBuild(before, t.last)).toBeUndefined();
    const ended = t.last;
    track(t, counters({ kvMisses: 100, kvLocalHits: 50 }), 14_000 + IDLE_MS + 1_000);
    expect(closedBuild(ended, t.last)).toEqual({ hits: 3, misses: 100, durationMs: 12_000 });
  });

  it("starts again from zero when the server restarted", () => {
    const t: Tracker = { changedAt: 0 };
    track(t, counters({ kvLocalHits: 100 }), 1);
    track(t, counters({ kvLocalHits: 3, kvMisses: 1 }), 2);
    expect(summarize(t.last!.counters)).toMatchObject({ hits: 3, misses: 1 });
  });
});
