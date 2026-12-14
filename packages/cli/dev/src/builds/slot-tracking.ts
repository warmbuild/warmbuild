import { Effect, Schema } from "effect";
import { readJsonIfPresent } from "@warmbuild/core/files";
import type { TagCounters } from "@warmbuild/cas/stats";
import { counterFields, IDLE_MS } from "./tracking.ts";
import type { DevPaths } from "../dev.ts";
import { writeState } from "../state-file.ts";

const TagCountersSchema = Schema.Struct({ hits: Schema.Number, misses: Schema.Number });

const StatsFile = Schema.Struct({
  ...counterFields,
  tags: Schema.optional(Schema.Record(Schema.String, TagCountersSchema)),
});

export const readStats = (paths: DevPaths) => readJsonIfPresent(paths.stats, StatsFile);

export interface WorktreeBuild {
  readonly startedAt: number;
  readonly endedAt: number;
  readonly hits: number;
  readonly misses: number;
}
const WorktreeBuildsFile = Schema.Record(
  Schema.String,
  Schema.Struct({
    startedAt: Schema.Number,
    endedAt: Schema.Number,
    hits: Schema.Number,
    misses: Schema.Number,
  }),
);

interface SlotState {
  base: TagCounters;
  last: TagCounters;
  changedAt: number;
  build?: WorktreeBuild;
}

export interface SlotTracker {
  slots: Map<string, SlotState>;
}

const NO_COUNTS: TagCounters = { hits: 0, misses: 0 };

const sameCounts = (a: TagCounters, b: TagCounters) => a.hits === b.hits && a.misses === b.misses;

// A restart of the server resets the counts to zero, so a first sight right after a start is a
// build that just began.
const firstSight = (totals: TagCounters, now: number): SlotState => ({
  base: NO_COUNTS,
  last: totals,
  changedAt: now,
  build: { startedAt: now, endedAt: now, hits: totals.hits, misses: totals.misses },
});

const advanceSlot = (slot: SlotState, totals: TagCounters, now: number) => {
  const restarted = totals.hits < slot.last.hits || totals.misses < slot.last.misses;
  if (restarted || now - slot.changedAt > IDLE_MS || !slot.build) {
    slot.base = restarted ? NO_COUNTS : slot.last;
    slot.build = { startedAt: now, endedAt: now, hits: 0, misses: 0 };
  }
  slot.last = totals;
  slot.changedAt = now;
  slot.build = {
    ...slot.build,
    endedAt: now,
    hits: totals.hits - slot.base.hits,
    misses: totals.misses - slot.base.misses,
  };
};

export const trackSlots = (
  tracker: SlotTracker,
  tags: Readonly<Record<string, TagCounters>>,
  now: number,
): Array<string> => {
  const changed: Array<string> = [];
  for (const [tag, totals] of Object.entries(tags)) {
    const slot = tracker.slots.get(tag);
    if (!slot) {
      tracker.slots.set(tag, firstSight(totals, now));
      changed.push(tag);
    } else if (!sameCounts(slot.last, totals)) {
      advanceSlot(slot, totals, now);
      changed.push(tag);
    }
  }
  return changed;
};

export const readWorktreeBuilds = Effect.fn("readWorktreeBuilds")(function* (paths: DevPaths) {
  const stored = yield* readJsonIfPresent(paths.worktreeBuilds, WorktreeBuildsFile);
  const builds: Record<string, WorktreeBuild> = { ...stored };
  return builds;
});

export const writeWorktreeBuilds = (
  paths: DevPaths,
  builds: Readonly<Record<string, WorktreeBuild>>,
) => writeState(paths.worktreeBuilds, JSON.stringify(builds));
