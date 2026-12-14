import { Array as Arr, Effect, FileSystem, Option, Order, Path, Schema } from "effect";
import { githubWorkspace } from "@warmbuild/core/environment-variables";
import { xcodeFromPlist } from "@warmbuild/xcode/xcode-version";
import { resolveDestination } from "./destination.ts";
import { type KeyInputs, keyOf, testRunnerEnv } from "./test-key.ts";
import { toolOutput } from "./tool-output.ts";
import { testTargets } from "./xctestrun-targets.ts";

export class TestCacheError extends Schema.TaggedError<TestCacheError>()("TestCacheError", {
  message: Schema.String,
}) {}

const PlistJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown));

const readPlist = (file: string) =>
  Effect.gen(function* () {
    const unreadable = new TestCacheError({ message: `plutil could not read ${file}` });
    const json = yield* toolOutput("plutil", ["-convert", "json", "-o", "-", file]);
    if (!json) return yield* unreadable;
    return yield* Schema.decodeUnknownEffect(PlistJson)(json).pipe(
      Effect.mapError(() => unreadable),
    );
  });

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

export interface TargetFlags {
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
    const hint = "run xcodebuild build-for-testing first";
    const message = `no .xctestrun in ${derivedData}/Build/Products: ${hint}`;
    return yield* new TestCacheError({ message });
  });

export const workspaceOf = Effect.fn("workspaceOf")(function* (option: Option.Option<string>) {
  if (Option.isSome(option)) return option.value;
  const workspace = yield* githubWorkspace;
  return workspace ?? process.cwd();
});

export const xcodeVersion = Effect.gen(function* () {
  const fromPlist = yield* xcodeFromPlist();
  if (fromPlist) return fromPlist;
  const printed = yield* toolOutput("xcodebuild", ["-version"]);
  return printed?.trim().split("\n").join(" ") ?? "";
});

// Config reads variables by name; these are named by a prefix, so the environment is read here,
// once, at the command's edge.
const testRunnerVariables = Effect.sync(() => testRunnerEnv(process.env));

const keyInputs = Effect.fnUntraced(function* (options: TargetFlags) {
  const xcode = yield* xcodeVersion;
  const destination = yield* resolveDestination(options.destination);
  const env = yield* testRunnerVariables;
  const workspace = yield* workspaceOf(options.workspace);
  const inputs: KeyInputs = { xcode, destination, env, extra: options.extra, workspace };
  return inputs;
});

export const keyedTargets = Effect.fn("keyedTargets")(function* (options: TargetFlags) {
  const file = yield* xctestrunFile(options);
  const derivedData = Option.getOrUndefined(options.derivedData);
  const plist = yield* readPlist(file);
  const targets = testTargets(plist, file, derivedData);
  const inputs = yield* keyInputs(options);
  const xctestrunDirectory = file.slice(0, file.lastIndexOf("/"));
  const root = derivedData ? `${derivedData}/Build/Products` : xctestrunDirectory;
  const hashesSharedByTargetsOfOneHost = new Map<string, string>();
  const keyed = yield* Effect.forEach(targets, (target) =>
    keyOf(target, inputs, root, hashesSharedByTargetsOfOneHost),
  );
  return { file, inputs, targets: keyed };
});
