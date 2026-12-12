import { Clock, Effect } from "effect";

const POLL = "500 millis";

export const pollUntil = <R>(ms: number, check: Effect.Effect<boolean, never, R>) =>
  Effect.gen(function* () {
    const deadline = (yield* Clock.currentTimeMillis) + ms;
    while ((yield* Clock.currentTimeMillis) < deadline) {
      if (yield* check) return true;
      yield* Effect.sleep(POLL);
    }
    return false;
  });
