import {
  Array as Arr,
  Clock,
  Console,
  Effect,
  FileSystem,
  Layer,
  Option,
  Order,
  Path,
  Schema,
} from "effect";
import { Command, Flag } from "effect/cli";
import { reportFailure } from "@warmbuild/core/command-failure";
import {
  githubEventPath,
  githubRepository,
  githubWorkspace,
  warmbuildUrl,
} from "@warmbuild/core/environment-variables";
import { readJsonIfPresent } from "@warmbuild/core/files";
import { outputIfSucceeds } from "@warmbuild/core/run-command";
import { CredentialSource } from "@warmbuild/cas/credential-source";
import { httpTransport } from "@warmbuild/cas/http-transport";
import { Transport } from "@warmbuild/cas/transport";
import { xcodeFromPlist } from "@warmbuild/xcode/xcode-version";
import {
  type Destination,
  forcedOff,
  type KeyedTarget,
  keyOf,
  markdown,
  plan,
  type Plan,
  testRunnerEnv,
  testTargets,
  withFixedNarrowing,
} from "./plan.ts";

// `warmbuild test-cache plan` and `keys`: the test-result cache's keys from a build-for-testing's
// products, and which targets earlier passes let the job skip.

export const DEFAULT_URL = "https://cache.warmbuild.dev";
// plutil, simctl, sw_vers and xcodebuild -version answer in seconds; a minute means they hang.
const TOOL_TIMEOUT = "60 seconds";
// One request for every key; without an answer every target runs, so the job need not wait long.
const RESULTS_TIMEOUT = "30 seconds";

export class TestCacheError extends Schema.TaggedError<TestCacheError>()("TestCacheError", {
  message: Schema.String,
}) {}

const tool = (command: string, args: ReadonlyArray<string>) =>
  outputIfSucceeds(command, args, { timeout: TOOL_TIMEOUT });

const PlistJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown));

// An .xctestrun (a property list) as JSON.
const readPlist = (file: string) =>
  Effect.gen(function* () {
    const unreadable = new TestCacheError({ message: `plutil could not read ${file}` });
    const json = yield* tool("plutil", ["-convert", "json", "-o", "-", file]);
    if (!json) return yield* unreadable;
    return yield* Schema.decodeUnknownEffect(PlistJson)(json).pipe(
      Effect.mapError(() => unreadable),
    );
  });

// "platform=iOS Simulator,name=iPhone 17,OS=latest" as key=value pairs.
export const parseDestination = (destination: string): Record<string, string> => {
  const pairs = destination
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const separator = part.indexOf("=");
      return [part.slice(0, separator).trim(), part.slice(separator + 1).trim()] as const;
    });
  return Object.fromEntries(pairs);
};

const SimDevice = Schema.Struct({
  udid: Schema.String,
  name: Schema.String,
  deviceTypeIdentifier: Schema.optional(Schema.String),
});
const SimDevices = Schema.Struct({
  devices: Schema.optional(Schema.Record(Schema.String, Schema.Array(SimDevice))),
});
const SimRuntime = Schema.Struct({
  identifier: Schema.String,
  buildversion: Schema.optional(Schema.String),
  version: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  platform: Schema.optional(Schema.String),
});
const SimRuntimes = Schema.Struct({ runtimes: Schema.optional(Schema.Array(SimRuntime)) });

type SimRuntime = typeof SimRuntime.Type;

interface PlacedDevice {
  readonly runtime: string;
  readonly device: typeof SimDevice.Type;
}

// `xcrun simctl list -j <what>`, decoded; undefined when simctl cannot say.
const simctlList = <S extends Schema.Top & { readonly DecodingServices: never }>(
  what: string,
  schema: S,
) =>
  Effect.gen(function* () {
    const json = yield* tool("xcrun", ["simctl", "list", "-j", what]);
    if (!json) return undefined;
    const decode = Schema.decodeUnknownOption(Schema.fromJsonString(schema));
    return Option.getOrUndefined(decode(json));
  });

const macDestination = (fields: Record<string, string>) =>
  Effect.gen(function* () {
    const build = (yield* tool("sw_vers", ["-buildVersion"]))?.trim() ?? "?";
    const arch = fields.arch ?? (yield* tool("uname", ["-m"]))?.trim() ?? "?";
    const destination: Destination = {
      description: `macOS ${build} ${arch}`,
      key: `macos:${build}:${arch}`,
    };
    return destination;
  });

const isMac = (fields: Record<string, string>) =>
  /macos/i.test(fields.platform ?? "") && !/catalyst/i.test(fields.variant ?? "");

// The device a destination names: by id, else the newest runtime's device of that name (and OS).
export const matchDevice = (
  fields: Record<string, string>,
  devices: ReadonlyArray<PlacedDevice>,
  runtimeOf: (id: string) => SimRuntime | undefined,
) => {
  if (fields.id) {
    const byId = devices.find((entry) => entry.device.udid === fields.id);
    if (byId) return byId;
  }
  if (!fields.name) return undefined;
  const os = fields.OS;
  const runsOs = (entry: PlacedDevice) =>
    !os || os === "latest" || runtimeOf(entry.runtime)?.version === os;
  const named = devices.filter((entry) => entry.device.name === fields.name && runsOs(entry));
  const versionOf = (entry: PlacedDevice) => runtimeOf(entry.runtime)?.version ?? "";
  const newestFirst = Order.make<PlacedDevice>((a, b) => {
    const order = versionOf(b).localeCompare(versionOf(a), undefined, { numeric: true });
    return Math.sign(order) as -1 | 0 | 1;
  });
  return Arr.sort(named, newestFirst)[0];
};

// The Simulator runtime's build and the device type, or the Mac's OS build and architecture.
export const resolveDestination = Effect.fn("resolveDestination")(function* (destination: string) {
  const fields = parseDestination(destination);
  if (isMac(fields)) return yield* macDestination(fields);
  const devices = (yield* simctlList("devices", SimDevices))?.devices ?? {};
  const runtimes = (yield* simctlList("runtimes", SimRuntimes))?.runtimes ?? [];
  const placed = Object.entries(devices).flatMap(([runtime, list]) =>
    list.map((device) => ({ runtime, device })),
  );
  const runtimeOf = (id: string) => runtimes.find((runtime) => runtime.identifier === id);
  const match = matchDevice(fields, placed, runtimeOf);
  if (!match) {
    const asGiven: Destination = { description: destination, key: `as-given:${destination}` };
    return asGiven;
  }
  const runtime = runtimeOf(match.runtime);
  const build = runtime?.buildversion ?? match.runtime;
  const deviceType = match.device.deviceTypeIdentifier ?? match.device.name;
  const resolved: Destination = {
    description: `${runtime?.name ?? match.runtime} (${build}), ${match.device.name}`,
    key: `simulator:${match.runtime}:${build}:${deviceType}`,
  };
  return resolved;
});

// The newest .xctestrun in the derived data's Build/Products.
const newestXctestrun = (derivedData: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    const products = paths.join(derivedData, "Build", "Products");
    const names = yield* fileSystem.readDirectory(products).pipe(Effect.orElseSucceed(() => []));
    const files = names.filter((name) => name.endsWith(".xctestrun"));
    const withTimes = yield* Effect.forEach(files, (name) =>
      Effect.gen(function* () {
        const file = paths.join(products, name);
        const info = yield* fileSystem.stat(file);
        return { file, mtime: Option.getOrElse(info.mtime, () => new Date(0)).getTime() };
      }),
    );
    const newestFirst = Order.mapInput(
      Order.flip(Order.Number),
      (entry: { mtime: number }) => entry.mtime,
    );
    return Arr.sort(withTimes, newestFirst)[0]?.file;
  });

interface TargetFlags {
  readonly derivedData: Option.Option<string>;
  readonly xctestrun: Option.Option<string>;
  readonly destination: string;
  readonly extra: string;
  readonly workspace: Option.Option<string>;
}

const xctestrunFile = (options: TargetFlags) =>
  Effect.gen(function* () {
    if (Option.isSome(options.xctestrun)) return options.xctestrun.value;
    const derivedData = Option.getOrUndefined(options.derivedData);
    if (!derivedData) {
      return yield* new TestCacheError({ message: "pass --derived-data or --xctestrun" });
    }
    const file = yield* newestXctestrun(derivedData);
    if (file) return file;
    const message =
      `no .xctestrun in ${derivedData}/Build/Products: ` + "run xcodebuild build-for-testing first";
    return yield* new TestCacheError({ message });
  });

// The checkout: --workspace, else $GITHUB_WORKSPACE, else the current directory.
export const workspaceOf = (option: Option.Option<string>) =>
  Effect.gen(function* () {
    if (Option.isSome(option)) return option.value;
    return (yield* githubWorkspace) ?? process.cwd();
  });

export const xcodeVersion = Effect.gen(function* () {
  const fromPlist = yield* xcodeFromPlist();
  if (fromPlist) return fromPlist;
  const printed = yield* tool("xcodebuild", ["-version"]);
  return printed?.trim().split("\n").join(" ") ?? "";
});

// The TEST_RUNNER_ variables of this process. Config reads variables by name; these are named by
// a prefix, so the environment is read here, once, at the command's edge.
const testRunnerVariables = Effect.sync(() => testRunnerEnv(process.env));

const keyedTargets = (options: TargetFlags) =>
  Effect.gen(function* () {
    const file = yield* xctestrunFile(options);
    const derivedData = Option.getOrUndefined(options.derivedData);
    const targets = testTargets(yield* readPlist(file), file, derivedData);
    const inputs = {
      xcode: yield* xcodeVersion,
      destination: yield* resolveDestination(options.destination),
      env: yield* testRunnerVariables,
      extra: options.extra,
      workspace: yield* workspaceOf(options.workspace),
    };
    const xctestrunDirectory = file.slice(0, file.lastIndexOf("/"));
    const root = derivedData ? `${derivedData}/Build/Products` : xctestrunDirectory;
    // Targets hosted by one app hash it once.
    const memo = new Map<string, string>();
    const keyed = yield* Effect.forEach(targets, (target) => keyOf(target, inputs, root, memo));
    return { file, inputs, targets: keyed };
  });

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

// The workflow's event, for a full run asked for in a commit message or pull request.
export const workflowEvent = Effect.gen(function* () {
  const path = yield* githubEventPath;
  if (!path) return null;
  return (yield* readJsonIfPresent(path, Schema.Unknown)) ?? null;
});

const errorMessage = (error: unknown) =>
  typeof error === "object" && error !== null && "message" in error
    ? String(error.message)
    : String(error);

// Earlier passes with these keys; none when the server cannot say, and then every target runs.
export const earlierPasses = (keys: ReadonlyArray<string>, url: string) =>
  Effect.gen(function* () {
    return yield* (yield* Transport).testResults(keys);
  }).pipe(
    Effect.provide(httpTransport(url).pipe(Layer.provide(CredentialSource.fromEnv))),
    Effect.timeout(RESULTS_TIMEOUT),
    Effect.catch((error) =>
      Console.error(
        `warmbuild: no earlier test results (${errorMessage(error)}); every target runs`,
      ).pipe(Effect.as([])),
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
