import { Clock, Effect } from "effect";

const POLL = "500 millis";

export const pollUntil = <R>(ms: number, check: Effect.Effect<boolean, never, R>) =>
  Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis;
    const deadline = startedAt + ms;
    let now = startedAt;
    while (now < deadline) {
      const done = yield* check;
      if (done) return true;
      yield* Effect.sleep(POLL);
      now = yield* Clock.currentTimeMillis;
    }
    return false;
  });
