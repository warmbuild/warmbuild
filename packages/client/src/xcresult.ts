import { Effect, Option, Schema } from "effect";
import { Xcrun } from "./xcrun.ts";

// What `xcresulttool get` prints about a result bundle, decoded with Schema: its tests' summary
// and tree, and the logs of its build and of its whole action. Only the fields the report reads
// are declared; xcresulttool prints many more. Times are Unix seconds, except the build log's,
// which count from 2001-01-01 (BuildSummary.ts).

export interface TestNode {
  readonly nodeType?: string | undefined;
  readonly name?: string | undefined;
  readonly nodeIdentifier?: string | undefined;
  readonly result?: string | undefined;
  readonly durationInSeconds?: number | undefined;
  readonly children?: ReadonlyArray<TestNode> | undefined;
}

export const TestNode: Schema.Codec<TestNode> = Schema.Struct({
  nodeType: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  nodeIdentifier: Schema.optional(Schema.String),
  result: Schema.optional(Schema.String),
  durationInSeconds: Schema.optional(Schema.Number),
  children: Schema.optional(Schema.Array(Schema.suspend((): Schema.Codec<TestNode> => TestNode))),
});

export interface LogNode {
  readonly title?: string | undefined;
  readonly startTime?: number | undefined;
  readonly duration?: number | undefined;
  readonly subsections?: ReadonlyArray<LogNode> | undefined;
}

export const LogNode: Schema.Codec<LogNode> = Schema.Struct({
  title: Schema.optional(Schema.String),
  startTime: Schema.optional(Schema.Number),
  duration: Schema.optional(Schema.Number),
  subsections: Schema.optional(Schema.Array(Schema.suspend((): Schema.Codec<LogNode> => LogNode))),
});

const Device = Schema.Struct({
  deviceName: Schema.optional(Schema.String),
  osVersion: Schema.optional(Schema.String),
  osBuildNumber: Schema.optional(Schema.String),
  platform: Schema.optional(Schema.String),
});

export const TestSummary = Schema.Struct({
  title: Schema.optional(Schema.String),
  startTime: Schema.optional(Schema.Number),
  finishTime: Schema.optional(Schema.Number),
  totalTestCount: Schema.optional(Schema.Number),
  passedTests: Schema.optional(Schema.Number),
  failedTests: Schema.optional(Schema.Number),
  skippedTests: Schema.optional(Schema.Number),
  devicesAndConfigurations: Schema.optional(
    Schema.Array(Schema.Struct({ device: Schema.optional(Device) })),
  ),
});
export type TestSummary = typeof TestSummary.Type;

export const TestTree = Schema.Struct({
  testNodes: Schema.optional(Schema.Array(TestNode)),
});
export type TestTree = typeof TestTree.Type;

const BuildTask = Schema.Struct({
  title: Schema.optional(Schema.String),
  startTime: Schema.optional(Schema.Number),
  duration: Schema.optional(Schema.Number),
  commandInvocationDetails: Schema.optional(
    Schema.Struct({
      commandDetails: Schema.optional(Schema.String),
      emittedOutput: Schema.optional(Schema.String),
    }),
  ),
  attachments: Schema.optional(
    Schema.Array(
      Schema.Struct({
        uniformTypeIdentifier: Schema.optional(Schema.String),
        data: Schema.optional(Schema.String),
      }),
    ),
  ),
});

// `get log --type build`: the build's tasks, one level deep.
export const XcresultBuildLog = Schema.Struct({
  title: Schema.optional(Schema.String),
  startTime: Schema.optional(Schema.Number),
  duration: Schema.optional(Schema.Number),
  subsections: Schema.optional(Schema.Array(BuildTask)),
});
export type XcresultBuildLog = typeof XcresultBuildLog.Type;

// A result bundle's test run, as TestSummary.ts reads it.
export interface XcresultTests {
  readonly summary: TestSummary;
  readonly tests: TestTree;
  readonly actionLog?: LogNode | undefined;
  readonly buildLog?: LogNode | undefined;
}

export interface Xcresult {
  // Absent for `xcodebuild build`, whose bundle holds only the build log.
  readonly tests: XcresultTests | undefined;
  readonly buildLog: XcresultBuildLog | undefined;
}

const decodeOutput = <S extends Schema.Codec<unknown>>(schema: S, output: string | undefined) => {
  if (output === undefined) return undefined;
  const decoded = Schema.decodeUnknownOption(Schema.fromJsonString(schema))(output);
  return Option.getOrUndefined(decoded) as S["Type"] | undefined;
};

const xcresulttoolGet = <S extends Schema.Codec<unknown>>(
  bundle: string,
  schema: S,
  what: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const xcrun = yield* Xcrun;
    const args = ["xcresulttool", "get", ...what, "--path", bundle, "--compact"];
    return decodeOutput(schema, yield* xcrun.run(args));
  });

// xcresulttool describes a build-only bundle as a test run without tests.
const ranTests = (summary: TestSummary | undefined, tree: TestTree | undefined) =>
  (summary?.totalTestCount ?? 0) > 0 || (tree?.testNodes?.length ?? 0) > 0;

// A result bundle's tests and build log. Tests first: a test bundle's build log is usually also
// in Logs/Build, so under a short budget the tests matter more.
export const readXcresult = Effect.fn("readXcresult")(function* (bundle: string) {
  const summary = yield* xcresulttoolGet(bundle, TestSummary, ["test-results", "summary"]);
  const tree = summary
    ? yield* xcresulttoolGet(bundle, TestTree, ["test-results", "tests"])
    : undefined;
  const buildLog = yield* xcresulttoolGet(bundle, XcresultBuildLog, ["log", "--type", "build"]);
  if (!summary || !tree || !ranTests(summary, tree)) {
    const result: Xcresult = { tests: undefined, buildLog };
    return result;
  }
  const actionLog = yield* xcresulttoolGet(bundle, LogNode, ["log", "--type", "action"]);
  const result: Xcresult = { tests: { summary, tests: tree, actionLog, buildLog }, buildLog };
  return result;
});
