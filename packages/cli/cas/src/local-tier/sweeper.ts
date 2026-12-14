import { Clock, Effect, Ref } from "effect";
import { LocalStore } from "./local-store.ts";
import { markUsed } from "./files.ts";
import {
  collectGarbage,
  freeDiskBytes,
  isDiskLow,
  lowDiskWarning,
  type SweepSummary,
  sweepLine,
} from "./gc.ts";

const TICK = "1 minute";
const SWEEP_INTERVAL_MS = 60 * 60_000;
const SWEEP_AFTER_WRITTEN_SHARE = 0.1;
const LOW_DISK_SWEEP_INTERVAL_MS = 5 * 60_000;

export interface SweepSignals {
  readonly now: number;
  readonly lastSweepAt: number;
  readonly writtenSinceSweep: number;
  readonly freeBytes: number | undefined;
  readonly maxBytes: number;
}

export const sweepDue = (signals: SweepSignals) => {
  const elapsed = signals.now - signals.lastSweepAt;
  if (elapsed >= SWEEP_INTERVAL_MS) return true;
  if (signals.writtenSinceSweep >= signals.maxBytes * SWEEP_AFTER_WRITTEN_SHARE) return true;
  return isDiskLow(signals.freeBytes) && elapsed >= LOW_DISK_SWEEP_INTERVAL_MS;
};

interface SweeperState {
  readonly lastSweepAt: number;
  readonly writtenAtSweep: number;
}

const logSweep = (summary: SweepSummary) =>
  Effect.gen(function* () {
    if (summary.evictedFiles > 0) yield* Effect.logInfo(`warmbuild: ${sweepLine(summary)}`);
    if (isDiskLow(summary.freeBytes)) {
      yield* Effect.logWarning(`warmbuild: ${lowDiskWarning(summary.freeBytes!)}`);
    }
  });

const sweeperTick = (maxBytes: number, state: Ref.Ref<SweeperState>) =>
  Effect.gen(function* () {
    const local = yield* LocalStore;
    const now = yield* Clock.currentTimeMillis;
    const accessed = yield* local.takeAccessed;
    yield* markUsed(accessed, now);
    const written = yield* local.writtenBytes;
    const freeBytes = yield* freeDiskBytes(local.dir);
    const last = yield* Ref.get(state);
    const signals = {
      now,
      lastSweepAt: last.lastSweepAt,
      writtenSinceSweep: written - last.writtenAtSweep,
      freeBytes,
      maxBytes,
    };
    if (!sweepDue(signals)) return;
    const summary = yield* collectGarbage(local.dir, { maxBytes, forget: local.forget });
    yield* Ref.set(state, { lastSweepAt: now, writtenAtSweep: written });
    yield* logSweep(summary);
  }).pipe(
    Effect.catchCause((cause) => Effect.logWarning("warmbuild: local tier sweep failed", cause)),
  );

export const sweepLocalTier = Effect.fn("sweepLocalTier")(function* (maxBytes: number) {
  const state = yield* Ref.make<SweeperState>({ lastSweepAt: 0, writtenAtSweep: 0 });
  yield* Effect.forever(Effect.andThen(Effect.sleep(TICK), sweeperTick(maxBytes, state)));
});
