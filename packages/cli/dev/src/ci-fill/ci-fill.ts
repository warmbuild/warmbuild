import { type Duration, Effect, Option } from "effect";
import { readAccount } from "@warmbuild/auth/credentials";
import { environmentTransport } from "@warmbuild/cas/transport/http-transport";
import { Transport } from "@warmbuild/cas/transport/transport";
import { warmbuildUrl } from "@warmbuild/core/environment-variables";
import { DEFAULT_URL } from "@warmbuild/core/service-urls";
import { githubRepository } from "@warmbuild/selection/git/git";
import { localXcode } from "./xcode-version.ts";

const CI_JOBS_SEARCHED = 30;

export interface CiFill {
  readonly id: number;
  readonly sha: string;
  readonly ref: string;
  readonly createdAt: number;
  readonly xcode: string;
  readonly hits: number;
  readonly misses: number;
}

const lastFillOf = (repository: string) =>
  Effect.gen(function* () {
    const transport = yield* Transport;
    const insights = yield* transport.insights(repository, CI_JOBS_SEARCHED);
    const job = insights.jobs.find((candidate) => candidate.event === "push") ?? insights.jobs[0];
    if (!job) return undefined;
    const stored = yield* transport.ciReportById(job.id);
    const fill: CiFill = {
      id: job.id,
      sha: job.sha,
      ref: job.ref,
      createdAt: job.createdAt,
      xcode: stored.report.job.xcode,
      hits: job.cacheHits,
      misses: job.cacheMisses,
    };
    return fill;
  });

export const ciFill = Effect.fn("ciFill")(function* (repository: string) {
  const account = yield* readAccount();
  const configured = yield* warmbuildUrl;
  const base = configured || account?.cacheUrl || DEFAULT_URL;
  return yield* lastFillOf(repository).pipe(Effect.provide(environmentTransport(base)));
});

export type CiFillState =
  | { readonly kind: "no-checkout" }
  | { readonly kind: "not-on-github"; readonly checkout: string }
  | { readonly kind: "signed-out"; readonly repository: string }
  | { readonly kind: "unreachable"; readonly repository: string; readonly reason: string }
  | { readonly kind: "unfilled"; readonly repository: string; readonly mine: string | undefined }
  | {
      readonly kind: "filled";
      readonly repository: string;
      readonly fill: CiFill;
      readonly mine: string | undefined;
    };

export interface CiFillInput {
  readonly checkout: string | undefined;
  readonly signedIn: boolean;
  readonly timeout: Duration.Input;
  readonly lookUp?:
    | ((repository: string) => Effect.Effect<CiFill | undefined, unknown>)
    | undefined;
  readonly xcode?: Effect.Effect<string | undefined> | undefined;
}

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const boundedXcode = (input: CiFillInput) =>
  (input.xcode ?? localXcode).pipe(
    Effect.timeoutOption(input.timeout),
    Effect.map(Option.getOrUndefined),
  );

export const ciFillState = Effect.fn("ciFillState")(function* (input: CiFillInput) {
  const checkout = input.checkout;
  if (!checkout) return { kind: "no-checkout" } satisfies CiFillState;
  const repository = yield* githubRepository(checkout);
  if (!repository) return { kind: "not-on-github", checkout } satisfies CiFillState;
  if (!input.signedIn) return { kind: "signed-out", repository } satisfies CiFillState;
  const lookUp = (input.lookUp ?? ciFill)(repository).pipe(
    Effect.timeout(input.timeout),
    Effect.result,
  );
  const [fill, mine] = yield* Effect.all([lookUp, boundedXcode(input)], {
    concurrency: "unbounded",
  });
  if (fill._tag === "Failure") {
    const reason = messageOf(fill.failure);
    return { kind: "unreachable", repository, reason } satisfies CiFillState;
  }
  if (!fill.success) return { kind: "unfilled", repository, mine } satisfies CiFillState;
  const state: CiFillState = { kind: "filled", repository, fill: fill.success, mine };
  return state;
});
