import { Effect, Schema } from "effect";
import { readJsonIfPresent } from "@warmbuild/core/files";
import { failedRequests, type StatName, statNames, zeroCounters } from "@warmbuild/cas/stats";
import type { DevPaths } from "../dev.ts";
import { writeState } from "../state-file.ts";

// The server runs for days, so a build is a burst of cache traffic: activity after this much quiet
// starts a new one.
export const IDLE_MS = 20_000;

type Counters = Record<StatName, number>;

const Counter = Schema.Number.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0)));
export const counterFields = Object.fromEntries(statNames.map((name) => [name, Counter])) as {
  readonly [K in StatName]: typeof Counter;
};
const CountersSchema = Schema.Struct(counterFields);

export interface LastBuild {
  readonly startedAt: number;
  readonly endedAt: number;
  readonly counters: Counters;
}
const LastBuildSchema = Schema.Struct({
  startedAt: Schema.Number,
  endedAt: Schema.Number,
  counters: CountersSchema,
});

export interface Tracker {
  previous?: Counters;
  base?: Counters;
  changedAt: number;
  last?: LastBuild;
}

const same = (a: Counters, b: Counters) => statNames.every((name) => a[name] === b[name]);

const difference = (snapshot: Counters, base: Counters) =>
  Object.fromEntries(statNames.map((name) => [name, snapshot[name] - base[name]])) as Counters;

export const track = (tracker: Tracker, snapshot: Counters, now: number): boolean => {
  const previous = tracker.previous;
  tracker.previous = snapshot;
  if (!previous) {
    tracker.changedAt = now;
    return false;
  }
  if (same(previous, snapshot)) return false;
  const restarted = statNames.some((name) => snapshot[name] < previous[name]);
  const quietSince = now - tracker.changedAt > IDLE_MS;
  if (restarted || !tracker.base || !tracker.last || quietSince) {
    tracker.base = restarted ? zeroCounters() : previous;
    tracker.last = { startedAt: now, endedAt: now, counters: zeroCounters() };
  }
  tracker.changedAt = now;
  tracker.last = { ...tracker.last, endedAt: now, counters: difference(snapshot, tracker.base) };
  return true;
};

export const closedBuild = (before: LastBuild | undefined, after: LastBuild | undefined) => {
  if (!before || !after || after.startedAt === before.startedAt) return undefined;
  const lookups = summarize(before.counters);
  return {
    hits: lookups.hits,
    misses: lookups.misses,
    durationMs: before.endedAt - before.startedAt,
  };
};

export const summarize = (counters: Counters) => {
  const hits = counters.kvLocalHits + counters.kvRemoteHits;
  const lookups = hits + counters.kvMisses;
  return {
    hits,
    misses: counters.kvMisses,
    hitRate: lookups === 0 ? 0 : hits / lookups,
    remoteHits: counters.kvRemoteHits,
    localHits: counters.kvLocalHits,
    mbDown: counters.bytesDown / 1e6,
    mbUp: counters.bytesUp / 1e6,
    httpFailures: counters.httpFailures,
    failedRequests: failedRequests(counters),
  };
};

export const readLastBuild = (paths: DevPaths) =>
  readJsonIfPresent(paths.lastBuild, LastBuildSchema);

export const writeLastBuild = (paths: DevPaths, last: LastBuild) =>
  writeState(paths.lastBuild, JSON.stringify(last));
