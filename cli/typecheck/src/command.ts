import { Console, Effect, FileSystem, Option } from "effect";
import { Command, Flag } from "effect/cli";
import { reportFailure } from "@warmbuild/core/command-failure";
import { repoRoot } from "@warmbuild/selection/git";
import {
  DEFAULT_MAX_FILES,
  DEFAULT_THRESHOLD_MS,
  DEFAULT_WARN_MS,
  planTypecheck,
  type TypecheckPlan,
  xcconfigLines,
} from "./plan.ts";

// `warmbuild typecheck plan`: the Action's main step asks which targets of a pull request to time.
// Prints the xcconfig lines (none when nothing is timed) and writes the plan for the CI report.

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

const planNote = (plan: TypecheckPlan) => {
  if (plan.off) return `warmbuild: type-check timing off: ${plan.off}`;
  const unmapped = plan.unmapped.length
    ? ` (no target found for ${plural(plan.unmapped.length, "changed file")})`
    : "";
  return `warmbuild: timing type-checking in ${plan.targets.join(", ")}${unmapped}`;
};

const skippedNote = (skipped: { readonly target: string; readonly files: number }) =>
  `warmbuild: not timing ${skipped.target}: ${skipped.files} unchanged Swift files would ` +
  "compile without the cache (typecheck-max-files)";

const flags = {
  repo: Flag.String("repo").pipe(
    Flag.withDescription("Repository directory"),
    Flag.withDefault("."),
  ),
  out: Flag.String("out").pipe(
    Flag.withDescription(
      "Write the plan JSON here (the CI report reads it through WARMBUILD_TYPECHECK)",
    ),
    Flag.optional,
  ),
  threshold: Flag.Int("threshold").pipe(
    Flag.withDescription("Time functions and expressions from this many ms"),
    Flag.withDefault(DEFAULT_THRESHOLD_MS),
  ),
  warn: Flag.Int("warn").pipe(
    Flag.withDescription("Call a function slow from this many ms"),
    Flag.withDefault(DEFAULT_WARN_MS),
  ),
  maxFiles: Flag.Int("max-files").pipe(
    Flag.withDescription(
      "Leave out a target with more unchanged Swift files than this " +
        "(they would compile without the cache)",
    ),
    Flag.withDefault(DEFAULT_MAX_FILES),
  ),
  previousXcconfig: Flag.String("previous-xcconfig").pipe(
    Flag.withDescription("The XCODE_XCCONFIG_FILE the job set itself"),
    Flag.optional,
  ),
};

interface PlanFlags {
  readonly repo: string;
  readonly out: Option.Option<string>;
  readonly threshold: number;
  readonly warn: number;
  readonly maxFiles: number;
  readonly previousXcconfig: Option.Option<string>;
}

const runPlan = (options: PlanFlags) =>
  Effect.gen(function* () {
    const plan = yield* planTypecheck({
      repo: yield* repoRoot(options.repo),
      thresholdMs: options.threshold,
      warnMs: options.warn,
      maxFiles: options.maxFiles,
      previousXcconfig: Option.getOrUndefined(options.previousXcconfig),
    });
    if (Option.isSome(options.out)) {
      const fileSystem = yield* FileSystem.FileSystem;
      yield* fileSystem.writeFileString(options.out.value, JSON.stringify(plan));
    }
    yield* Console.error(planNote(plan));
    for (const skipped of plan.skipped ?? []) yield* Console.error(skippedNote(skipped));
    yield* Console.log(xcconfigLines(plan).join("\n"));
  }).pipe(
    Effect.catchTags({
      GitError: (error) => reportFailure(error.message),
      PlatformError: (error) => reportFailure(error.message),
    }),
  );

const planCommand = Command.make("plan", flags, runPlan).pipe(
  Command.withDescription(
    "Which targets a pull request's build times type-checking in, as xcconfig lines",
  ),
);

export const typecheckCommand = Command.make("typecheck").pipe(
  Command.withDescription("Type-check timing for pull requests (used by the Action)"),
  Command.withSubcommands([planCommand]),
);
