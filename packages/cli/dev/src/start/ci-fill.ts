import { Clock, Effect, Fiber } from "effect";
import { readAccount } from "@warmbuild/auth/credentials";
import { waiting } from "@warmbuild/core/terminal/output";
import { type CiFillState, ciFillState } from "../ci-fill/ci-fill.ts";
import { ciFillNotices } from "../ci-fill/notices.ts";

const START_CI_TIMEOUT = "4 seconds";

export const lookUpCiFill = (checkout: string | undefined) =>
  Effect.gen(function* () {
    const account = yield* readAccount();
    const now = yield* Clock.currentTimeMillis;
    const signedIn = account !== undefined && account.expiresAt >= now;
    return yield* ciFillState({ checkout, signedIn, timeout: START_CI_TIMEOUT });
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.as(Effect.logDebug("start: the CI fill lookup failed", cause), undefined),
    ),
  );

export const ciFillOf = (fiber: Fiber.Fiber<CiFillState | undefined>) =>
  Effect.gen(function* () {
    const state = yield* waiting(
      "Asking Warmbuild whether CI has filled the cache…",
      Fiber.join(fiber),
    );
    if (!state) return [];
    const now = yield* Clock.currentTimeMillis;
    return ciFillNotices(state, now);
  });
