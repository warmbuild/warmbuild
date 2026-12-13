import { CiReports } from "@warmbuild/backend/ci-reports";
import { sweepQuotas, UsageSource } from "@warmbuild/backend/quota-sweep";
import { TestResults } from "@warmbuild/backend/test-results";
import { Effect, Option } from "effect";
import { recheckAccess } from "./team/access.ts";

const pruneReports = Effect.all([
  CiReports.use((reports) => reports.prune(Date.now())).pipe(Effect.ignore),
  TestResults.use((results) => results.prune(Date.now())).pipe(Effect.ignore),
]);

const recheckRepositoryAccess = recheckAccess().pipe(
  Effect.tap((access) =>
    access.checked > 0 ? Effect.logInfo("access re-check", access) : Effect.void,
  ),
  Effect.ignore,
);

// Quotas are swept only where the Worker can read usage from Analytics Engine.
const sweepQuotasWhenMeasured = Effect.gen(function* () {
  const usage = yield* Effect.serviceOption(UsageSource);
  if (Option.isNone(usage)) return;
  const swept = yield* sweepQuotas.pipe(Effect.provideService(UsageSource, usage.value));
  yield* Effect.logInfo("quota sweep", swept);
});

export const sweep = Effect.all([pruneReports, recheckRepositoryAccess, sweepQuotasWhenMeasured], {
  discard: true,
}).pipe(Effect.withLogSpan("sweep"));
