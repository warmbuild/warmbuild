import { join } from "node:path";
import { Array as Arr, Effect, Schema } from "effect";
import { readJsonIfPresent } from "@warmbuild/core/files";
import type { DevPaths } from "../dev.ts";
import { writeState } from "../state-file.ts";

export const SLOTS = 64;

export const slotSockets = (dir: string) =>
  new Map(Array.from({ length: SLOTS }, (_, slot) => [join(dir, `${slot}.sock`), String(slot)]));

// Xcode's `:identifier` operator: every character other than a letter, digit or underscore
// becomes an underscore, and a leading digit gets one in front.
export const xcodeIdentifier = (text: string) => {
  const identifier = text.replace(/[^A-Za-z0-9_]/g, "_");
  return /^[0-9]/.test(identifier) ? `_${identifier}` : identifier;
};

const SlotTableFile = Schema.Record(Schema.String, Schema.Number);
export type SlotTable = Record<string, number>;

export const readSlots = Effect.fn("readSlots")(function* (paths: DevPaths) {
  const stored = yield* readJsonIfPresent(paths.slotTable, SlotTableFile);
  const table: SlotTable = { ...stored };
  return table;
});

const PRINTABLE_ASCII = /^[\x20-\x7e]+$/;

const slottable = (worktrees: ReadonlyArray<string>) => {
  const byIdentifier = Arr.groupBy(worktrees, xcodeIdentifier);
  return worktrees.filter(
    (worktree) =>
      PRINTABLE_ASCII.test(worktree) &&
      !/\s/.test(worktree) &&
      byIdentifier[xcodeIdentifier(worktree)]!.length === 1,
  );
};

const validSlot = (slot: number | undefined): slot is number =>
  slot !== undefined && slot >= 0 && slot < SLOTS;

export const slotTable = (previous: Readonly<SlotTable>, worktrees: ReadonlyArray<string>) => {
  const usable = slottable(worktrees);
  const table: SlotTable = {};
  const taken = new Set<number>();
  for (const worktree of usable) {
    const slot = previous[worktree];
    if (validSlot(slot) && !taken.has(slot)) {
      table[worktree] = slot;
      taken.add(slot);
    }
  }
  const free = Arr.range(0, SLOTS - 1).filter((slot) => !taken.has(slot));
  const newcomers = usable.filter((worktree) => table[worktree] === undefined);
  for (const [worktree, slot] of Arr.zip(newcomers, free)) {
    table[worktree] = slot;
  }
  return table;
};

export const assignSlots = Effect.fn("assignSlots")(function* (
  paths: DevPaths,
  worktrees: ReadonlyArray<string>,
) {
  const previous = yield* readSlots(paths);
  const table = slotTable(previous, worktrees);
  if (JSON.stringify(table) !== JSON.stringify(previous)) {
    yield* writeState(paths.slotTable, JSON.stringify(table, null, 2));
  }
  return table;
});
