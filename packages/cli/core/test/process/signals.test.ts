import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { isAlive, sendSignal } from "../../src/process/signals.ts";

// Above the largest pid macOS and Linux hand out by default.
const UNUSED_PID = 4_194_305;
// pid 1 belongs to root: a signal from this test's user is refused with EPERM unless it is root.
const INIT_PID = 1;

describe("signals", () => {
  it.effect("finds this process alive", () =>
    Effect.gen(function* () {
      expect(yield* isAlive(process.pid)).toBe(true);
    }),
  );

  it.effect("finds a pid nobody holds dead", () =>
    Effect.gen(function* () {
      expect(yield* isAlive(UNUSED_PID)).toBe(false);
    }),
  );

  it.effect("finds a process of another user alive", () =>
    Effect.gen(function* () {
      expect(yield* isAlive(INIT_PID)).toBe(true);
    }),
  );

  it.effect("tells whether a signal reached its process", () =>
    Effect.gen(function* () {
      expect(yield* sendSignal(process.pid, 0)).toBe(true);
      expect(yield* sendSignal(UNUSED_PID, 0)).toBe(false);
    }),
  );
});
