import { Clock, Effect, Schema } from "effect";
import { githubEventName } from "@warmbuild/core/environment-variables";
import { readTextIfPresent } from "@warmbuild/core/files";
import { resolveBase } from "@warmbuild/selection/git/git";
import { changedSwiftFiles } from "./changed-swift.ts";
import {
  type Checkout,
  changedTargets,
  directoryOf,
  readCheckout,
  unchangedFilesPerTarget,
} from "./timed-targets.ts";

// Every frontend flag is part of the compilation cache key (measured with swiftc 6.4
// -cache-compile-job), so the timing flags go only to the pull request's changed targets, which
// miss the cache for those files anyway, and never to the default branch, which fills the cache.
// They are warnings, so targets that treat warnings as errors are left out.
// -debug-time-function-bodies would avoid the warnings, but it prints to the compiler's stderr,
// which Xcode 26+ does not keep for its in-process Swift compiles.

export const PLAN_VERSION = 1;
export const DEFAULT_THRESHOLD_MS = 100;
export const DEFAULT_WARN_MS = 1000;
export const DEFAULT_MAX_FILES = 60;
const MAX_TARGETS = 30;

const LineRange = Schema.Tuple([Schema.Number, Schema.Number]);

export const TypecheckPlan = Schema.Struct({
  version: Schema.Number,
  createdAt: Schema.Number,
  base: Schema.NullOr(Schema.String),
  thresholdMs: Schema.Number,
  warnMs: Schema.Number,
  targets: Schema.Array(Schema.String),
  files: Schema.Record(
    Schema.String,
    Schema.Struct({ ranges: Schema.Array(LineRange), added: Schema.Boolean }),
  ),
  off: Schema.NullOr(Schema.String),
  unmapped: Schema.Array(Schema.String),
  skipped: Schema.optional(
    Schema.Array(Schema.Struct({ target: Schema.String, files: Schema.Number })),
  ),
});
export type TypecheckPlan = typeof TypecheckPlan.Type;

const PULL_REQUEST_EVENT = /^pull_request/;
const SETS_SWIFT_FLAGS = /^\s*OTHER_SWIFT_FLAGS\b/m;

export interface PlanOptions {
  readonly repo: string;
  readonly thresholdMs?: number;
  readonly warnMs?: number;
  readonly maxFiles?: number;
  readonly previousXcconfig?: string | undefined;
  readonly now?: number;
}

type PlanWith = (rest: Partial<TypecheckPlan>) => TypecheckPlan;

const planWith = (options: PlanOptions, createdAt: number): PlanWith => {
  const thresholdMs = Math.max(1, Math.round(options.thresholdMs ?? DEFAULT_THRESHOLD_MS));
  const warnMs = Math.max(thresholdMs, Math.round(options.warnMs ?? DEFAULT_WARN_MS));
  return (rest) => ({
    version: PLAN_VERSION,
    createdAt,
    base: null,
    thresholdMs,
    warnMs,
    targets: [],
    files: {},
    off: null,
    unmapped: [],
    ...rest,
  });
};

const xcconfigSetsSwiftFlags = Effect.fnUntraced(function* (file: string | undefined) {
  if (!file) return false;
  const text = yield* readTextIfPresent(file);
  return text !== undefined && SETS_SWIFT_FLAGS.test(text);
});

interface ChangedCheckout {
  readonly base: string;
  readonly swift: ReadonlyArray<string>;
  readonly files: TypecheckPlan["files"];
  readonly checkout: Checkout;
  readonly maxFiles: number;
}

const strictProjectFile = (checkout: Checkout) =>
  checkout.warningsAsErrorsFiles.find((path) => !path.endsWith("Package.swift"));

const noTargetReason = (strictPackages: ReadonlyArray<string>) =>
  strictPackages.length
    ? "the changed files' packages treat warnings as errors"
    : "no build target found for the changed Swift files";

const tooManyUnchangedReason = (maxFiles: number) =>
  `the changed targets hold more than ${maxFiles} unchanged Swift files, ` +
  "which would compile without the cache";

const tooManyTargetsReason = (targetCount: number) =>
  `the pull request changes ${targetCount} targets (timing more would cost most of the cache)`;

const planChangedTargets = (plan: PlanWith, changes: ChangedCheckout): TypecheckPlan => {
  const { base, swift, files, checkout, maxFiles } = changes;
  const strictProject = strictProjectFile(checkout);
  if (strictProject) {
    const off = `${strictProject} treats warnings as errors, and the timings are warnings`;
    return plan({ base, files, off });
  }
  const strictPackages = checkout.warningsAsErrorsFiles.map(directoryOf);
  const { targets, unmapped } = changedTargets(swift, checkout.index, strictPackages);
  if (targets.size === 0)
    return plan({ base, files, unmapped, off: noTargetReason(strictPackages) });
  const unchanged = unchangedFilesPerTarget(checkout, swift, targets);
  const unchangedIn = (target: string) => unchanged.get(target) ?? 0;
  const sorted = [...targets].sort();
  const skipped = sorted
    .filter((target) => unchangedIn(target) > maxFiles)
    .map((target) => ({ target, files: unchangedIn(target) }));
  const timed = sorted.filter((target) => unchangedIn(target) <= maxFiles);
  if (timed.length === 0) {
    return plan({ base, files, unmapped, skipped, off: tooManyUnchangedReason(maxFiles) });
  }
  if (timed.length > MAX_TARGETS) {
    return plan({ base, files, off: tooManyTargetsReason(timed.length) });
  }
  return plan({ base, files, targets: timed, unmapped, skipped });
};

export const planTypecheck = Effect.fn("planTypecheck")(function* (options: PlanOptions) {
  const createdAt = options.now ?? (yield* Clock.currentTimeMillis);
  const plan = planWith(options, createdAt);
  const event = yield* githubEventName;
  if (!PULL_REQUEST_EVENT.test(event ?? "")) {
    return plan({
      off: "not a pull request (the default branch fills the cache with its usual settings)",
    });
  }
  const jobSetsSwiftFlags = yield* xcconfigSetsSwiftFlags(options.previousXcconfig);
  if (jobSetsSwiftFlags) {
    return plan({ off: "the job's own XCODE_XCCONFIG_FILE sets OTHER_SWIFT_FLAGS" });
  }
  const resolved = yield* resolveBase(options.repo, null);
  if (!resolved) return plan({ off: "no base commit to compare with" });
  const base = resolved.rev;
  const { swift, files } = yield* changedSwiftFiles(options.repo, base);
  if (swift.length === 0) return plan({ base, off: "the pull request changes no Swift file" });
  const checkout = yield* readCheckout(options.repo);
  const maxFiles = Math.max(0, Math.round(options.maxFiles ?? DEFAULT_MAX_FILES));
  return planChangedTargets(plan, { base, swift, files, checkout, maxFiles });
});

// TARGET_NAME as an xcconfig setting name: Xcode's :c99extidentifier turns everything else into _.
export const c99 = (name: string) => name.replace(/[^A-Za-z0-9_]/g, "_").replace(/^([0-9])/, "_$1");

export const xcconfigLines = (plan: TypecheckPlan): Array<string> => {
  if (plan.targets.length === 0) return [];
  const flags = [
    `-Xfrontend -warn-long-function-bodies=${plan.thresholdMs}`,
    `-Xfrontend -warn-long-expression-type-checking=${plan.thresholdMs}`,
  ].join(" ");
  // Resolves to FLAGS_NO, which is defined, only where warnings are not errors.
  const whenWarningsAreNotErrors =
    "$(WARMBUILD_TYPECHECK_FLAGS_$(SWIFT_TREAT_WARNINGS_AS_ERRORS:default=NO))";
  const targetLines = [...new Set(plan.targets.map(c99))].map(
    (target) => `WARMBUILD_TYPECHECK_TARGET_${target} = ${whenWarningsAreNotErrors}`,
  );
  return [
    `WARMBUILD_TYPECHECK_FLAGS_NO = ${flags}`,
    ...targetLines,
    "OTHER_SWIFT_FLAGS = $(inherited) " +
      "$(WARMBUILD_TYPECHECK_TARGET_$(TARGET_NAME:c99extidentifier))",
  ];
};
