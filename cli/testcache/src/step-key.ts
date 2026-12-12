import { createHash } from "node:crypto";
import { isAbsolute, relative, resolve } from "node:path";
import { Effect, FileSystem, Option, Schema } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import { outputIfSucceeds } from "@warmbuild/core/run-command";

// The key of a cached CI step (`swift test` of a package, a package's `xcodebuild build` or
// build-for-testing): unlike a test target's key, which hashes what build-for-testing produced, it
// hashes what the step reads, so the job can leave the step out before anything is built. That is
// every file of the package and of the local packages it depends on (as git lists them, so
// ignored build output is left out), the command, the toolchain, the destination and the
// workflow's extra key. Remote dependencies count through the package's Package.resolved.

export const STEP_KEY_VERSION = 1;

// A package with more local packages than this is a workspace, better keyed by its paths.
const MAX_PACKAGES = 50;
// git answers from the index; a stuck one means the key cannot be computed, and the step runs.
const GIT_TIMEOUT = "30 seconds";
// Files hashed at once: enough to keep the disk busy, few enough to stay under the fd limit.
const HASH_CONCURRENCY = 32;
// The executable bits of a file mode: a script that loses them fails differently.
const EXECUTABLE_BITS = 0o111;

// What went wrong when a step has no key. The step then runs, and the message says why.
export class StepKeyError extends Schema.TaggedError<StepKeyError>()("StepKeyError", {
  message: Schema.String,
}) {}

// The parts of `swift package dump-package` that name the package's dependencies.
const DumpedDependency = Schema.Struct({
  fileSystem: Schema.optional(Schema.Array(Schema.Struct({ path: Schema.String }))),
  sourceControl: Schema.optional(Schema.Array(Schema.Unknown)),
  registry: Schema.optional(Schema.Array(Schema.Unknown)),
});
export const DumpedPackage = Schema.Struct({
  dependencies: Schema.optional(Schema.Array(DumpedDependency)),
});
export type DumpedPackage = typeof DumpedPackage.Type;

// The directories of a package's local (path) dependencies, as the manifest names them.
export const localDependencies = (dumped: DumpedPackage): Array<string> =>
  (dumped.dependencies ?? []).flatMap((dependency) =>
    (dependency.fileSystem ?? []).map((entry) => entry.path),
  );

// Whether a package depends on anything fetched: a git repository or a registry.
export const hasRemoteDependencies = (dumped: DumpedPackage): boolean =>
  (dumped.dependencies ?? []).some(
    (dependency) =>
      (dependency.sourceControl ?? []).length > 0 || (dependency.registry ?? []).length > 0,
  );

// Everything a step's key is made of. Paths are relative to the checkout.
export interface StepMaterial {
  readonly name: string;
  readonly command: string;
  readonly toolchain: string;
  readonly destination: string;
  readonly extra: string;
  // The package directories the step builds, the root first.
  readonly packages: ReadonlyArray<string>;
  // Relative path → content hash, sorted by path.
  readonly files: ReadonlyArray<readonly [string, string]>;
}

export const stepKey = (material: StepMaterial): string =>
  createHash("sha256")
    .update(JSON.stringify({ v: STEP_KEY_VERSION, ...material }))
    .digest("hex");

// How the key reads a package's manifest: `swift package dump-package`'s JSON, or undefined when
// it cannot (no Swift, a manifest that does not compile). Tests pass their own.
export type DumpPackage = (
  directory: string,
) => Effect.Effect<string | undefined, never, ChildProcessSpawner.ChildProcessSpawner>;

// SwiftPM compiles the manifest first, which takes seconds on a cold runner.
const DUMP_TIMEOUT = "120 seconds";

export const swiftDumpPackage: DumpPackage = (directory) =>
  outputIfSucceeds("swift", ["package", "dump-package", "--package-path", directory], {
    timeout: DUMP_TIMEOUT,
  });

const decodeDumped = Schema.decodeUnknownOption(Schema.fromJsonString(DumpedPackage));

const dumpedPackage = (directory: string, dump: DumpPackage) =>
  Effect.gen(function* () {
    const json = yield* dump(directory);
    const decoded = json === undefined ? Option.none() : decodeDumped(json);
    if (Option.isSome(decoded)) return decoded.value;
    const message = `swift package dump-package could not read the manifest in ${directory}`;
    return yield* new StepKeyError({ message });
  });

export interface PackageClosure {
  // The package and every local package it reaches, the root first, as absolute paths.
  readonly directories: ReadonlyArray<string>;
  // Whether any of them depends on a remote package.
  readonly remote: boolean;
}

const tooManyPackages = (root: string) =>
  new StepKeyError({
    message: `${root} reaches more than ${MAX_PACKAGES} local packages: list its paths instead`,
  });

// The package at `root` and its local dependencies, followed transitively.
export const packageClosure = Effect.fn("packageClosure")(function* (
  root: string,
  dump: DumpPackage,
) {
  const directories: Array<string> = [];
  const queue = [resolve(root)];
  let remote = false;
  while (queue.length > 0) {
    const directory = queue.shift()!;
    if (directories.includes(directory)) continue;
    if (directories.length >= MAX_PACKAGES) return yield* tooManyPackages(root);
    directories.push(directory);
    const dumped = yield* dumpedPackage(directory, dump);
    remote = remote || hasRemoteDependencies(dumped);
    const dependencies = localDependencies(dumped).map((path) => resolve(directory, path));
    queue.push(...dependencies);
  }
  const closure: PackageClosure = { directories, remote };
  return closure;
});

// A path below the checkout, relative to it ("" for the checkout); undefined for one outside it.
export const relativeInside = (workspace: string, path: string): string | undefined => {
  const relativePath = relative(resolve(workspace), resolve(workspace, path));
  if (relativePath === ".." || relativePath.startsWith("../") || isAbsolute(relativePath)) {
    return undefined;
  }
  return relativePath;
};

// SwiftPM's and Xcode's build output, in case a .gitignore does not leave it out.
const BUILD_OUTPUT = /(^|\/)(\.build|DerivedData)\//;

const notInside = (path: string) =>
  new StepKeyError({ message: `${path} is outside the checkout, so git cannot list its files` });

// Each input path relative to the checkout.
const relativeInputs = (workspace: string, inputs: ReadonlyArray<string>) =>
  Effect.forEach(inputs, (input) => {
    const relativePath = relativeInside(workspace, input);
    if (relativePath === undefined) return Effect.fail(notInside(input));
    return Effect.succeed(relativePath || ".");
  });

// The files below the inputs that git tracks or would add: committed, changed and new ones, never
// ignored ones.
const listedFiles = (workspace: string, inputs: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const args = ["-C", workspace, "ls-files", "-z", "--cached", "--others", "--exclude-standard"];
    const output = yield* outputIfSucceeds("git", [...args, "--", ...inputs], {
      timeout: GIT_TIMEOUT,
    });
    if (output === undefined) {
      return yield* new StepKeyError({ message: `git could not list the files of ${workspace}` });
    }
    const files = output.split("\0").filter((file) => file && !BUILD_OUTPUT.test(file));
    if (files.length > 0) return Array.from(new Set(files)).sort();
    const message = `git lists no files under ${inputs.join(", ")}`;
    return yield* new StepKeyError({ message });
  });

const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

// A file's hash: a symlink by its target, a file by its executable bits and its contents. A file
// git still lists but the checkout deleted hashes as "missing".
const fileHash = (workspace: string, file: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = resolve(workspace, file);
    const link = yield* Effect.option(fileSystem.readLink(path));
    if (Option.isSome(link)) return [file, `link:${link.value}`] as const;
    const info = yield* Effect.option(fileSystem.stat(path));
    const bytes = yield* Effect.option(fileSystem.readFile(path));
    if (Option.isNone(info) || Option.isNone(bytes)) return [file, "missing"] as const;
    const executable = (info.value.mode & EXECUTABLE_BITS) !== 0 ? "x" : "-";
    return [file, `${executable}${sha256(bytes.value)}`] as const;
  });

const unpinned = (root: string) =>
  new StepKeyError({
    message:
      `${root} depends on remote packages without a Package.resolved: ` +
      "what it resolves can change between runs",
  });

// A remote dependency is only the same input when the root's Package.resolved pins it.
const checkPinned = (root: string, closure: PackageClosure, files: ReadonlyArray<string>) => {
  const resolvedFile = root === "." ? "Package.resolved" : `${root}/Package.resolved`;
  if (!closure.remote || files.includes(resolvedFile)) return Effect.void;
  return Effect.fail(unpinned(root));
};

export interface StepKeyRequest {
  readonly name: string;
  readonly command: string;
  readonly toolchain: string;
  readonly destination: string;
  readonly extra: string;
  // The checkout, which every path must be below.
  readonly workspace: string;
  // The Swift package the step builds, if any; its local dependencies are added.
  readonly packagePath: string | undefined;
  // Other files and directories the step reads (a workspace, scripts, fixtures).
  readonly paths: ReadonlyArray<string>;
}

export interface StepKey {
  readonly key: string;
  readonly material: StepMaterial;
}

const noToolchain = new StepKeyError({
  message: "neither Xcode nor swift says which version it is",
});

const noInputs = new StepKeyError({ message: "the step names no package and no paths" });

// The package directories of a request: its package and the local ones it reaches.
const requestPackages = (request: StepKeyRequest, dump: DumpPackage) =>
  Effect.gen(function* () {
    if (request.packagePath === undefined) return { directories: [], remote: false };
    const absolute = resolve(request.workspace, request.packagePath);
    return yield* packageClosure(absolute, dump);
  });

// The step's key from what it reads. Fails with StepKeyError when any input cannot be read; the
// caller then runs the step.
export const stepKeyOf = Effect.fn("stepKeyOf")(function* (
  request: StepKeyRequest,
  dump: DumpPackage,
) {
  if (!request.toolchain.trim()) return yield* noToolchain;
  if (request.packagePath === undefined && request.paths.length === 0) return yield* noInputs;
  const closure = yield* requestPackages(request, dump);
  const packages = yield* relativeInputs(request.workspace, closure.directories);
  const paths = yield* relativeInputs(request.workspace, request.paths);
  const files = yield* listedFiles(request.workspace, [...packages, ...paths]);
  if (packages[0] !== undefined) yield* checkPinned(packages[0], closure, files);
  const hashes = yield* Effect.forEach(files, (file) => fileHash(request.workspace, file), {
    concurrency: HASH_CONCURRENCY,
  });
  const material: StepMaterial = {
    name: request.name,
    command: request.command.trim(),
    toolchain: request.toolchain,
    destination: request.destination,
    extra: request.extra,
    packages,
    files: hashes,
  };
  const result: StepKey = { key: stepKey(material), material };
  return result;
});
