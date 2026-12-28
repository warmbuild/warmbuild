import { CacheApi } from "@warmbuild/api";
import { Effect, Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { makeCacheWriteHandlers } from "./cache-write-handlers.ts";
import { makeReportReadHandlers } from "./report-read-handlers.ts";
import { SessionAuthLive } from "./session/auth.ts";
import { SessionLive } from "./session/routes.ts";

const HealthLive = HttpApiBuilder.group(CacheApi, "health", (handlers) =>
  handlers.handle("health", () => Effect.succeed({ service: "warmbuild-cache-api", status: "ok" })),
);

const CacheLive = HttpApiBuilder.group(
  CacheApi,
  "cache",
  Effect.fn(function* (handlers) {
    const writes = yield* makeCacheWriteHandlers;
    const reads = yield* makeReportReadHandlers;
    return handlers
      .handle("batch", ({ payload }) => writes.batch(payload))
      .handle("report", ({ payload }) => writes.report(payload))
      .handle("ciReport", ({ payload }) => writes.ciReport(payload))
      .handle("testResults", ({ payload }) => writes.lookupTestResults(payload.keys))
      .handle("testHints", ({ query }) => reads.hints(query.repository, query.pr))
      .handle("branchFailures", ({ query }) =>
        reads.failuresOnDefaultBranch(query.repository, query.branch),
      )
      .handle("repositories", () => reads.repositories)
      .handle("insights", ({ query }) => reads.insights(query.repository, query.limit))
      .handle("ciReportById", ({ params }) => reads.reportById(params.id))
      .handle("tests", ({ query }) => reads.tests(query.repository, query.kind, query.limit));
  }),
);

export const ApiLive = HttpApiBuilder.layer(CacheApi).pipe(
  Layer.provide([HealthLive, SessionLive, CacheLive]),
  Layer.provide(SessionAuthLive),
);
