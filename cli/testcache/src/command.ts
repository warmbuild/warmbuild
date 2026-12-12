import { Clock, Console, Effect, FileSystem, Option } from "effect";
import { Command, Flag } from "effect/cli";
import { reportFailure } from "@warmbuild/core/process/command-failure";
import { githubRepository, warmbuildUrl } from "@warmbuild/core/environment-variables";
import { DEFAULT_URL, earlierPasses } from "./earlier-passes.ts";
import { keyedTargets, type TargetFlags, type TestCacheError } from "./keyed-targets.ts";
import { withFixedNarrowing } from "./narrowing.ts";
import { forcedOff, markdown, plan, type Plan } from "./plan.ts";
import type { KeyedTarget } from "./test-key.ts";
import { workflowEvent } from "./workflow-event.ts";

const common = {
  derivedData: Flag.String("derived-data").pipe(
    Flag.withDescription("The -derivedDataPath of build-for-testing"),
    Flag.optional,
  ),
  xctestrun: Flag.String("xctestrun").pipe(
    Flag.withDescription("The .xctestrun file (default: the newest in the derived data)"),
    Flag.optional,
  ),
  destination: Flag.String("destination").pipe(
    Flag.withDescription("The -destination the tests run on, e.g. id=<udid>"),
    Flag.withDefault(""),
  ),
  workspace: Flag.String("workspace").pipe(
    Flag.withDescription("The checkout (default $GITHUB_WORKSPACE or the current directory)"),
    Flag.optional,
  ),
  extra: Flag.String("extra-key").pipe(
    Flag.withDescription("Anything else that changes the results, made part of every key"),
    Flag.withDefault(""),
  ),
};

export const failures = {
  TestCacheError: (error: TestCacheError) => reportFailure(error.message),
  PlatformError: (error: { readonly message: string }) => reportFailure(error.message),
};

const configurationText = (configuration: string) => (configuration ? ` (${configuration})` : "");

const printKeys = (options: TargetFlags & { readonly json: boolean }) =>
  Effect.gen(function* () {
    const { file, inputs, targets } = yield* keyedTargets(options);
    const view = {
      xctestrun: file,
      inputs,
      targets: targets.map((target: KeyedTarget) => ({
        target: target.name,
        configuration: target.configuration,
        key: target.key,
        products: target.productHashes,
      })),
    };
    if (options.json) return yield* Console.log(JSON.stringify(view, null, 2));
    for (const target of view.targets) {
      const configuration = configurationText(target.configuration);
      yield* Console.log(`${target.key}  ${target.target}${configuration}`);
    }
  }).pipe(Effect.catchTags(failures));

export const keysCommand = Command.make(
  "keys",
  {
    ...common,
    json: Flag.Boolean("json").pipe(Flag.withDefault(false), Flag.withDescription("Print JSON")),
  },
  printKeys,
).pipe(
  Command.withDescription(
    "Print each test target's test-result cache key, and the hash of every product it holds",
  ),
);

const targetNote = (target: Plan["targets"][number]) => {
  const from = target.reused;
  const label = `${target.target}${configurationText(target.configuration)}`;
  if (from) return `${label}: reused from run ${from.runId} (commit ${from.sha.slice(0, 7)})`;
  return `${label}: ${target.scope === "partial" ? "runs some tests" : "runs"}`;
};

interface PlanFlags extends TargetFlags {
  readonly args: string;
  readonly workflowArgs: string;
  readonly off: boolean;
  readonly url: Option.Option<string>;
  readonly out: Option.Option<string>;
  readonly summary: Option.Option<string>;
}

const writePlanOutputs = (options: PlanFlags, testPlan: Plan) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    if (Option.isSome(options.out)) {
      yield* fileSystem.writeFileString(options.out.value, JSON.stringify(testPlan));
    }
    if (Option.isSome(options.summary)) {
      const repository = (yield* githubRepository) ?? "";
      const text = markdown(testPlan, repository);
      yield* fileSystem.writeFileString(options.summary.value, text, { flag: "a" });
    }
  });

const runPlan = (options: PlanFlags) =>
  Effect.gen(function* () {
    const keyed = yield* keyedTargets(options);
    const targets = withFixedNarrowing(keyed.targets, options.workflowArgs);
    const off = options.off ? "cache-tests is false" : forcedOff(yield* workflowEvent);
    const url = Option.getOrUndefined(options.url) || (yield* warmbuildUrl) || DEFAULT_URL;
    const keys = targets.map((target) => target.key);
    const found = off ? [] : yield* earlierPasses(keys, url);
    const now = yield* Clock.currentTimeMillis;
    const testPlan = plan(targets, options.args, found, off, now, options.workflowArgs);
    yield* writePlanOutputs(options, testPlan);
    for (const target of testPlan.targets) yield* Console.error(`warmbuild: ${targetNote(target)}`);
    yield* Console.log(JSON.stringify({ tests: testPlan.tests, args: testPlan.args }));
  }).pipe(Effect.catchTags(failures));

export const planCommand = Command.make(
  "plan",
  {
    ...common,
    args: Flag.String("args").pipe(
      Flag.withDescription(
        "The -only-testing / -skip-testing arguments test selection adds (a partial run)",
      ),
      Flag.withDefault(""),
    ),
    workflowArgs: Flag.String("workflow-args").pipe(
      Flag.withDescription(
        "The workflow's own -only-testing / -skip-testing arguments, the same on every run " +
          "(part of each narrowed target's key, so its passes are recorded)",
      ),
      Flag.withDefault(""),
    ),
    off: Flag.Boolean("off").pipe(
      Flag.withDescription("Run every target (results are still recorded)"),
      Flag.withDefault(false),
    ),
    url: Flag.String("url").pipe(Flag.withDescription("Cache API URL"), Flag.optional),
    out: Flag.String("out").pipe(
      Flag.withDescription("Write the plan as JSON here, for the post step"),
      Flag.optional,
    ),
    summary: Flag.String("summary").pipe(
      Flag.withDescription("Append a Markdown summary to this file"),
      Flag.optional,
    ),
  },
  runPlan,
).pipe(
  Command.withDescription(
    "Between build-for-testing and test-without-building: leave out the test targets that " +
      "passed before with the same products",
  ),
);
