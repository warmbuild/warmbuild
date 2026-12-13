import { Clock, Duration, Effect } from "effect";
import { selftest } from "@warmbuild/cas/selftest";
import { exists } from "@warmbuild/core/files";

const SERVER_POLL = Duration.millis(200);

const serverAnswers = (socketPath: string) =>
  Effect.gen(function* () {
    if (!(yield* exists(socketPath))) return false;
    return yield* selftest(socketPath);
  });

export const waitForServer = Effect.fn("waitForServer")(function* (
  socketPath: string,
  within: Duration.Duration,
) {
  const deadline = (yield* Clock.currentTimeMillis) + Duration.toMillis(within);
  while ((yield* Clock.currentTimeMillis) < deadline) {
    if (yield* serverAnswers(socketPath)) return true;
    yield* Effect.sleep(SERVER_POLL);
  }
  return false;
});
