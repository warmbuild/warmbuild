import type { BuildReport, Protocol, StoredCiReport, TestHints, TestResult } from "@warmbuild/api";
import type { BranchFailures } from "@warmbuild/api/branch-failures";
import type { CiReport } from "@warmbuild/api/ci-report/ci-report";
import type { TestKind, TestStat } from "@warmbuild/api/test-stats";
import type { Insights } from "@warmbuild/api/web-api/insights";
import { Context, type Effect, Schema } from "effect";
import { FailureReason } from "../stats.ts";

export class TransportError extends Schema.TaggedError<TransportError>()("TransportError", {
  message: Schema.String,
  unavailable: Schema.Boolean,
  reason: Schema.optional(FailureReason),
}) {}

export interface RepositorySummary {
  readonly repository: string;
  readonly reports: number;
  readonly lastAt: number;
}

export class Transport extends Context.Service<
  Transport,
  {
    readonly canWrite: Effect.Effect<boolean, TransportError>;
    readonly tenantId: Effect.Effect<string, TransportError>;
    readonly send: (
      ops: ReadonlyArray<Protocol.BatchOp>,
    ) => Effect.Effect<ReadonlyArray<Protocol.BatchResult>, TransportError>;
    readonly report: (report: BuildReport) => Effect.Effect<void, TransportError>;
    readonly ciReport: (report: CiReport) => Effect.Effect<void, TransportError>;
    readonly testHints: (
      repository: string | undefined,
      pr?: number,
    ) => Effect.Effect<TestHints, TransportError>;
    readonly branchFailures: (
      repository: string | undefined,
      branch: string | undefined,
    ) => Effect.Effect<BranchFailures, TransportError>;
    readonly testResults: (
      keys: ReadonlyArray<string>,
    ) => Effect.Effect<ReadonlyArray<TestResult>, TransportError>;
    readonly repositories: Effect.Effect<ReadonlyArray<RepositorySummary>, TransportError>;
    readonly insights: (
      repository: string | undefined,
      limit?: number,
    ) => Effect.Effect<Insights, TransportError>;
    readonly ciReportById: (id: number) => Effect.Effect<StoredCiReport, TransportError>;
    readonly tests: (
      repository: string | undefined,
      kind: TestKind,
      limit: number,
    ) => Effect.Effect<ReadonlyArray<TestStat>, TransportError>;
  }
>()("warmbuild/Transport") {}

export const errorTag = (error: unknown) => (error as { _tag?: string })?._tag;

const messageOf = (error: unknown) =>
  error instanceof Error
    ? error.message
    : String((error as { message?: string })?.message ?? error);

const httpClientReason = (error: unknown): FailureReason => {
  const reason = errorTag((error as { reason?: unknown }).reason);
  if (reason === "TransportError" || reason === "InvalidUrlError") return "network";
  if (reason === "EncodeError") return "key";
  return "server";
};

export const toTransportError = (error: unknown): TransportError => {
  switch (errorTag(error)) {
    case "TransportError":
      return error as TransportError;
    case "NotApproved":
      return new TransportError({
        message: "this account is not approved for Warmbuild yet",
        unavailable: true,
        reason: "account",
      });
    case "QuotaExceeded":
      return new TransportError({
        message: `quota used up: ${(error as { quota: string }).quota}`,
        unavailable: true,
        reason: "account",
      });
    case "CacheDisabled":
      return new TransportError({
        message: "Warmbuild is switched off",
        unavailable: true,
        reason: "account",
      });
    case "Unauthorized":
      return new TransportError({
        message: `unauthorized: ${messageOf(error)}`,
        unavailable: false,
        reason: "token",
      });
    case "BadBatch":
      return new TransportError({
        message: `rejected: ${messageOf(error)}`,
        unavailable: false,
        reason: "key",
      });
    case "HttpClientError":
      return new TransportError({
        message: messageOf(error),
        unavailable: false,
        reason: httpClientReason(error),
      });
    case undefined:
    default:
      return new TransportError({
        message: messageOf(error),
        unavailable: false,
        reason: "server",
      });
  }
};
