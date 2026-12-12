import { Clock, Console, Effect, FileSystem, Option, Result } from "effect";
import { Command, Flag } from "effect/cli";
import { reportFailure } from "@warmbuild/core/command-failure";
import { githubRepository, warmbuildUrl } from "@warmbuild/core/environment-variables";
import { readJsonIfPresent } from "@warmbuild/core/files";
import { outputIfSucceeds } from "@warmbuild/core/run-command";
import {
  DEFAULT_URL,
  earlierPasses,
  resolveDestination,
  workflowEvent,
  workspaceOf,
  xcodeVersion,
} from "./command.ts";
import { forcedOff } from "./plan.ts";
import { type StepKeyRequest, stepKeyOf, swiftDumpPackage } from "./step-key.ts";
import {
  noKeyMarkdown,
  recorded,
  type StepPlan,
  StepPlan as StepPlanSchema,
  stepMarkdown,
  stepNote,
  stepPlan,
} from "./step-plan.ts";

// `warmbuild test-cache step plan` and `step record`: a CI step keyed by what it reads (a Swift
// package's `swift test`, a package's `xcodebuild build` or build-for-testing), left out when the
// same inputs passed before. The Action's step-cache step runs both around the workflow's command.

// swift, sw_vers and uname answer at once; a minute means they hang.
const TOOL_TIMEOUT = "60 seconds";

const toolOutput = (command: string, args: ReadonlyArray<string>) =>
  outputIfSucceeds(command, args, { timeout: TOOL_TIMEOUT }).pipe(
    Effect.map((output) => output?.trim() ?? ""),
  );

// The Xcode and the Swift toolchain the step builds with; empty when neither answers.
const toolchainOf = Effect.gen(function* () {
  const xcode = yield* xcodeVersion;
  const swift = yield* toolOutput("swift", ["--version"]);
  return [xcode, swift.split("\n").join(" ")].filter(Boolean).join(" | ");
});

// The machine `swift test` runs on: its OS build (macOS) or kernel (Linux), and architecture.
const hostDestination = Effect.gen(function* () {
  const macBuild = yield* toolOutput("sw_vers", ["-buildVersion"]);
  const system = macBuild ? `macos:${macBuild}` : yield* toolOutput("uname", ["-sr"]);
  const arch = yield* toolOutput("uname", ["-m"]);
  return `host:${system}:${arch}`;
});

const destinationKey = (destination: string) =>
  Effect.gen(function* () {
    if (!destination) return yield* hostDestination;
    return (yield* resolveDestination(destination)).key;
  });

// Writing a plan or a summary failed: the Action then runs the step anyway.
const stepFailures = {
  PlatformError: (error: { readonly message: string }) => reportFailure(error.message),
};

// One path per line or separated by spaces, as an Action input or a shell variable gives them.
export const splitPaths = (text: string): Array<string> => text.split(/\s+/).filter(Boolean);

interface StepFlags {
  readonly name: string;
  readonly command: string;
  readonly packagePath: Option.Option<string>;
  readonly paths: string;
  readonly destination: string;
  readonly extra: string;
  readonly workspace: Option.Option<string>;
  readonly off: boolean;
  readonly url: Option.Option<string>;
  readonly out: Option.Option<string>;
  readonly summary: Option.Option<string>;
}

const keyRequest = (options: StepFlags) =>
  Effect.gen(function* () {
    const request: StepKeyRequest = {
      name: options.name,
      command: options.command,
      toolchain: yield* toolchainOf,
      destination: yield* destinationKey(options.destination),
      extra: options.extra,
      workspace: yield* workspaceOf(options.workspace),
      packagePath: Option.getOrUndefined(options.packagePath),
      paths: splitPaths(options.paths),
    };
    return request;
  });

const appendSummary = (options: StepFlags, text: string) =>
  Effect.gen(function* () {
    if (Option.isNone(options.summary)) return;
    const fileSystem = yield* FileSystem.FileSystem;
    yield* fileSystem.writeFileString(options.summary.value, text, { flag: "a" });
  });

// No key: the step runs, and the log and the summary say why.
const runWithoutKey = (options: StepFlags, why: string) =>
  Effect.gen(function* () {
    yield* Console.error(`warmbuild: ${options.name}: runs: no key (${why})`);
    yield* appendSummary(options, noKeyMarkdown(options.name, why));
    yield* Console.log(JSON.stringify({ run: true, key: null, why }));
  });

const writePlan = (options: StepFlags, plan: StepPlan) =>
  Effect.gen(function* () {
    if (Option.isNone(options.out)) return;
    const fileSystem = yield* FileSystem.FileSystem;
    yield* fileSystem.writeFileString(options.out.value, JSON.stringify(plan));
  });

const planWithKey = (options: StepFlags, key: string) =>
  Effect.gen(function* () {
    const off = options.off ? "cache-steps is false" : forcedOff(yield* workflowEvent);
    const url = Option.getOrUndefined(options.url) || (yield* warmbuildUrl) || DEFAULT_URL;
    const found = off ? [] : yield* earlierPasses([key], url);
    const now = yield* Clock.currentTimeMillis;
    const plan = stepPlan({ name: options.name, key, found, off, now });
    yield* writePlan(options, plan);
    yield* appendSummary(options, stepMarkdown(plan, (yield* githubRepository) ?? ""));
    const note = stepNote(plan);
    yield* Console.error(`warmbuild: ${note}`);
    yield* Console.log(JSON.stringify({ run: plan.reused === null, key, why: note }));
  });

const runStepPlan = (options: StepFlags) =>
  Effect.gen(function* () {
    const request = yield* keyRequest(options);
    const key = yield* Effect.result(stepKeyOf(request, swiftDumpPackage));
    if (Result.isFailure(key)) return yield* runWithoutKey(options, key.failure.message);
    yield* planWithKey(options, key.success.key);
  }).pipe(Effect.catchTags(stepFailures));

const stepPlanCommand = Command.make(
  "plan",
  {
    name: Flag.String("name").pipe(
      Flag.withDescription("The step's name, as the job summary and the dashboard show it"),
    ),
    command: Flag.String("command").pipe(
      Flag.withDescription("The command the step runs, made part of the key"),
    ),
    packagePath: Flag.String("package-path").pipe(
      Flag.withDescription("The Swift package it builds; its local dependencies are added"),
      Flag.optional,
    ),
    paths: Flag.String("paths").pipe(
      Flag.withDescription("Other files and directories it reads, separated by spaces or lines"),
      Flag.withDefault(""),
    ),
    destination: Flag.String("destination").pipe(
      Flag.withDescription("The -destination of an xcodebuild step (default: this machine)"),
      Flag.withDefault(""),
    ),
    extra: Flag.String("extra-key").pipe(
      Flag.withDescription("Anything else that changes the result, made part of the key"),
      Flag.withDefault(""),
    ),
    workspace: Flag.String("workspace").pipe(
      Flag.withDescription("The checkout (default $GITHUB_WORKSPACE or the current directory)"),
      Flag.optional,
    ),
    off: Flag.Boolean("off").pipe(
      Flag.withDescription("Run the step (a pass is still recorded)"),
      Flag.withDefault(false),
    ),
    url: Flag.String("url").pipe(Flag.withDescription("Cache API URL"), Flag.optional),
    out: Flag.String("out").pipe(
      Flag.withDescription("Write the plan as JSON here, for `step record` and the post step"),
      Flag.optional,
    ),
    summary: Flag.String("summary").pipe(
      Flag.withDescription("Append a Markdown line to this file"),
      Flag.optional,
    ),
  },
  runStepPlan,
).pipe(
  Command.withDescription(
    "Key a CI step by the files it reads and say whether it runs: " +
      'prints {"run": true|false, "key", "why"}',
  ),
);

interface RecordFlags {
  readonly plan: string;
  readonly exitCode: number;
  readonly durationMs: number;
}

const runStepRecord = (options: RecordFlags) =>
  Effect.gen(function* () {
    const plan = yield* readJsonIfPresent(options.plan, StepPlanSchema);
    if (!plan) return yield* reportFailure(`no step plan in ${options.plan}`);
    const done = recorded(plan, options.exitCode, options.durationMs);
    const fileSystem = yield* FileSystem.FileSystem;
    yield* fileSystem.writeFileString(options.plan, JSON.stringify(done));
    yield* Console.error(`warmbuild: ${done.name}: ${done.status}`);
  }).pipe(Effect.catchTags(stepFailures));

const stepRecordCommand = Command.make(
  "record",
  {
    plan: Flag.String("plan").pipe(Flag.withDescription("The file `step plan --out` wrote")),
    exitCode: Flag.Int("exit-code").pipe(Flag.withDescription("How the step's command exited")),
    durationMs: Flag.Int("duration-ms").pipe(
      Flag.withDescription("How long it took"),
      Flag.withDefault(0),
    ),
  },
  runStepRecord,
).pipe(
  Command.withDescription(
    "After the step ran: record how it ended, so the post step reports a pass for its key",
  ),
);

export const stepCommand = Command.make("step").pipe(
  Command.withDescription(
    "Skip a CI step (swift test, a package build) whose inputs passed before",
  ),
  Command.withSubcommands([stepPlanCommand, stepRecordCommand]),
);
