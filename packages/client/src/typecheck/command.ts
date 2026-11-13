import { writeFileSync } from "node:fs";
import { Console, Effect, Option } from "effect";
import { Command, Flag } from "effect/cli";
import { repoRoot } from "../selection/Git.ts";
import { DEFAULT_MAX_FILES, DEFAULT_THRESHOLD_MS, DEFAULT_WARN_MS, planTypecheck, xcconfigLines } from "./Plan.ts";

// `warmbuild typecheck plan`: the Action's main step asks which targets of a pull request to time.
// Prints the xcconfig lines (none when nothing is timed) and writes the plan for the CI report.
const planCommand = Command.make(
  "plan",
  {
    repo: Flag.String("repo").pipe(Flag.withDescription("Repository directory"), Flag.withDefault(".")),
    out: Flag.String("out").pipe(Flag.withDescription("Write the plan JSON here (the CI report reads it through WARMBUILD_TYPECHECK)"), Flag.optional),
    threshold: Flag.Int("threshold").pipe(Flag.withDescription("Time functions and expressions from this many ms"), Flag.withDefault(DEFAULT_THRESHOLD_MS)),
    warn: Flag.Int("warn").pipe(Flag.withDescription("Call a function slow from this many ms"), Flag.withDefault(DEFAULT_WARN_MS)),
    maxFiles: Flag.Int("max-files").pipe(
      Flag.withDescription("Leave out a target with more unchanged Swift files than this (they would compile without the cache)"),
      Flag.withDefault(DEFAULT_MAX_FILES),
    ),
    previousXcconfig: Flag.String("previous-xcconfig").pipe(Flag.withDescription("The XCODE_XCCONFIG_FILE the job set itself"), Flag.optional),
  },
  (o) =>
    Effect.gen(function* () {
      const plan = planTypecheck({
        repo: repoRoot(o.repo),
        env: process.env,
        thresholdMs: o.threshold,
        warnMs: o.warn,
        maxFiles: o.maxFiles,
        previousXcconfig: Option.getOrUndefined(o.previousXcconfig),
      });
      if (Option.isSome(o.out)) writeFileSync(o.out.value, JSON.stringify(plan));
      process.stderr.write(
        plan.off
          ? `warmbuild: type-check timing off: ${plan.off}\n`
          : `warmbuild: timing type-checking in ${plan.targets.join(", ")}${plan.unmapped.length ? ` (no target found for ${plan.unmapped.length} changed file${plan.unmapped.length === 1 ? "" : "s"})` : ""}\n`,
      );
      for (const s of plan.skipped ?? []) process.stderr.write(`warmbuild: not timing ${s.target}: ${s.files} unchanged Swift files would compile without the cache (typecheck-max-files)\n`);
      yield* Console.log(xcconfigLines(plan).join("\n"));
    }),
).pipe(Command.withDescription("Which targets a pull request's build times type-checking in, as xcconfig lines"));

export const typecheckCommand = Command.make("typecheck").pipe(
  Command.withDescription("Type-check timing for pull requests (used by the Action)"),
  Command.withSubcommands([planCommand]),
);
