import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { pollUntil } from "../src/poll-until.ts";

const SHORT_WAIT_MS = 1200;

describe("pollUntil", () => {
  it.live("returns as soon as the check passes", () =>
    Effect.gen(function* () {
      let checks = 0;
      const check = Effect.sync(() => {
        checks += 1;
        return true;
      });
      const passed = yield* pollUntil(SHORT_WAIT_MS, check);
      expect(passed).toBe(true);
      expect(checks).toBe(1);
    }),
  );

  it.live("checks again until the check passes", () =>
    Effect.gen(function* () {
      let checks = 0;
      const check = Effect.sync(() => {
        checks += 1;
        return checks === 2;
      });
      const passed = yield* pollUntil(SHORT_WAIT_MS, check);
      expect(passed).toBe(true);
      expect(checks).toBe(2);
    }),
  );

  it.live("gives up after the deadline, and never checks with no time at all", () =>
    Effect.gen(function* () {
      let checks = 0;
      const check = Effect.sync(() => {
        checks += 1;
        return false;
      });
      const none = yield* pollUntil(0, check);
      expect(none).toBe(false);
      expect(checks).toBe(0);
      const late = yield* pollUntil(SHORT_WAIT_MS, check);
      expect(late).toBe(false);
      expect(checks).toBeGreaterThan(1);
    }),
  );
});
