import {
  BadBatch,
  CurrentSession,
  Limits,
  Protocol,
  type BuildReport,
  type CiReport,
  type SessionClaims,
} from "@warmbuild/api";
import { MAX_REPORT_BYTES } from "@warmbuild/api/ci-report/ci-report";
import { CiReports } from "@warmbuild/backend/ci-reports";
import { TestResults } from "@warmbuild/backend/test-results";
import { defaultRegions, TenantDirectory, type TenantRecord } from "@warmbuild/backend/tenants";
import { Effect, Option } from "effect";
import { HttpServerRequest } from "effect/http";
import { Activation } from "./activation.ts";
import { runBatch } from "./batch.ts";
import { ObjectStore, orderRegions, type Scope } from "./object-store.ts";
import { type Counter, Usage } from "./usage.ts";

const isWarmPullRequestBuild = (session: SessionClaims, payload: BuildReport) =>
  session.ref.startsWith("refs/pull/") && payload.hits > 0 && payload.hits >= payload.misses;

// The run and the event are what GitHub signed, not what the job says: a pull request's job
// cannot pass for a push, which the selection hints and summaries read.
const signedRun = (session: SessionClaims, job: CiReport["job"]) => {
  const [runId, runAttempt] = session.build.split("/").slice(-2);
  if (!runId || !/^\d+$/.test(runId)) return {};
  return { runId, runAttempt: Number(runAttempt) || job.runAttempt };
};

const signedEvent = (session: SessionClaims) => (session.event ? { event: session.event } : {});

const withSignedRun = (payload: CiReport, session: SessionClaims): CiReport => ({
  ...payload,
  job: { ...payload.job, ...signedRun(session, payload.job), ...signedEvent(session) },
});

const continentOf = (source: object) => {
  const continent = source instanceof Request ? source.cf?.continent : undefined;
  return typeof continent === "string" ? continent : undefined;
};

const decodeOps = (payload: Uint8Array) =>
  Effect.gen(function* () {
    if (payload.length > Limits.maxRequestBytes)
      return yield* new BadBatch({ message: "batch too large" });
    const ops = yield* Effect.try({
      try: () => Protocol.decodeBatch(payload),
      catch: (e) => new BadBatch({ message: String(e instanceof Error ? e.message : e) }),
    });
    if (ops.length > Limits.maxOpsPerBatch)
      return yield* new BadBatch({ message: "too many operations" });
    return ops;
  });

const isStorageFull = (record: Option.Option<TenantRecord>) =>
  Option.isSome(record) && record.value.tenant.over_quota === "storage";

const scopeFor = (
  session: SessionClaims,
  record: Option.Option<TenantRecord>,
  request: HttpServerRequest.HttpServerRequest,
): Scope => {
  const regions = Option.isSome(record) ? record.value.tenant.regions : defaultRegions;
  return {
    tenantId: session.tenantId,
    regions: orderRegions(regions, continentOf(request.source)),
  };
};

const sessionRecorder = (session: SessionClaims) => ({
  tenantId: session.tenantId,
  repository: session.repository,
  ref: session.ref,
  trusted: session.canWrite,
});

export const makeCacheWriteHandlers = Effect.gen(function* () {
  const tenants = yield* TenantDirectory;
  const usage = yield* Usage;
  const store = yield* ObjectStore;
  const reports = yield* CiReports;
  const testResults = yield* TestResults;
  const activation = yield* Activation;

  const event = (
    session: SessionClaims,
    kind: "batch" | "build",
    counters: Parameters<typeof usage.record>[0]["counters"],
  ) =>
    usage.record({
      kind,
      tenantId: session.tenantId,
      repository: session.repository,
      ref: session.ref,
      build: session.build,
      subject: session.subject,
      pool: session.pool ?? "standard",
      counters,
    });

  const tenantRecord = (tenantId: string) =>
    tenants.get(tenantId).pipe(Effect.orElseSucceed(() => Option.none()));

  const markBatchMilestones = (session: SessionClaims, counters: Record<Counter, number>) =>
    Effect.gen(function* () {
      if (counters.kvPuts + counters.bundlePuts > counters.invalid)
        yield* activation.mark(session.tenantId, "first_write");
      if (counters.kvHits + counters.bundleHits > 0)
        yield* activation.mark(session.tenantId, "first_hit");
    });

  const batch = (payload: Uint8Array) =>
    Effect.gen(function* () {
      const session = yield* CurrentSession;
      const ops = yield* decodeOps(payload);
      const record = yield* tenantRecord(session.tenantId);
      const storageFull = isStorageFull(record);
      const request = yield* HttpServerRequest.HttpServerRequest;
      const scope = scopeFor(session, record, request);
      const started = Date.now();
      const outcome = yield* runBatch(session, scope, ops, { storageFull }).pipe(
        Effect.provideService(ObjectStore, store),
      );
      yield* event(session, "batch", { ...outcome.counters, durationMs: Date.now() - started });
      yield* markBatchMilestones(session, outcome.counters);
      return Protocol.encodeResults(outcome.results);
    });

  const report = (payload: BuildReport) =>
    Effect.gen(function* () {
      const session = yield* CurrentSession;
      yield* event(session, "build", {
        hits: payload.hits,
        misses: payload.misses,
        durationMs: payload.durationMs,
        r2Reads: payload.remoteReads,
        r2Writes: payload.remoteWrites,
        bytesOut: payload.bytesDown,
        bytesIn: payload.bytesUp,
      });
      if (isWarmPullRequestBuild(session, payload)) {
        yield* activation.mark(session.tenantId, "first_warm_pr");
      }
    });

  const ciReport = (payload: CiReport) =>
    Effect.gen(function* () {
      const session = yield* CurrentSession;
      if (!session.repository)
        return yield* new BadBatch({ message: "CI reports come from GitHub Actions jobs" });
      if (JSON.stringify(payload).length > MAX_REPORT_BYTES)
        return yield* new BadBatch({ message: "report too large" });
      const signed = withSignedRun(payload, session);
      yield* reports
        .save({
          tenantId: session.tenantId,
          repository: session.repository,
          ref: session.ref,
          build: session.build,
          report: signed,
        })
        .pipe(
          Effect.mapError(() => new BadBatch({ message: "could not store the report, try again" })),
        );
      yield* testResults
        .record(sessionRecorder(session), signed)
        .pipe(
          Effect.mapError(
            () => new BadBatch({ message: "could not record the passed test targets, try again" }),
          ),
        );
    });

  const lookupTestResults = (keys: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const session = yield* CurrentSession;
      if (!session.repository)
        return yield* new BadBatch({ message: "test results belong to GitHub Actions jobs" });
      const results = yield* testResults
        .lookup(sessionRecorder(session), keys)
        .pipe(
          Effect.mapError(() => new BadBatch({ message: "could not read the reports, try again" })),
        );
      return { results };
    });

  return { batch, report, ciReport, lookupTestResults };
});
