import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { Effect, FileSystem } from "effect";
import { readBytesIfPresent, realPathIfPresent, writeAtomic } from "@warmbuild/core/files";
import type { DevPaths } from "./dev.ts";
import { nixStoreProgram, runningProgram } from "./update/nix-store.ts";

const CELLAR_NODE = /^(.*)\/Cellar\/([^/]+)\/[^/]+\/bin\/node$/;

// Homebrew's versioned Cellar path disappears with the next `brew upgrade node`; its opt link
// does not.
export const stableNode = Effect.fn("stableNode")(function* (node: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const real = yield* fileSystem.realPath(node).pipe(Effect.orDie);
  const match = CELLAR_NODE.exec(real);
  if (!match) return real;
  const opt = `${match[1]}/opt/${match[2]}/bin/node`;
  const optTarget = yield* realPathIfPresent(opt);
  return optTarget === real ? opt : real;
});

const copyProgram = (source: string, paths: DevPaths) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const installed = yield* realPathIfPresent(paths.program);
    if (source === resolve(paths.program) || source === installed) return;
    const temporary = `${paths.program}.${process.pid}.tmp`;
    yield* fileSystem.copyFile(source, temporary);
    yield* fileSystem.rename(temporary, paths.program);
  });

export const launcher = (paths: DevPaths, node: string): ReadonlyArray<string> =>
  paths.kind === "binary" ? [paths.program] : [node, paths.program];

const PROGRAM_MODE = 0o755;

// A bundle left from a Node.js install goes, so that Homebrew's wrapper (which prefers a newer
// ~/.warmbuild bundle) does not run a stale one.
const installBinary = (paths: DevPaths, source: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* copyProgram(source, paths);
    yield* fileSystem.chmod(paths.program, PROGRAM_MODE);
    yield* fileSystem.remove(paths.bundle, { force: true });
    return { launcher: launcher(paths, "") };
  });

const installBundle = (paths: DevPaths, source: string, node: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* copyProgram(source, paths);
    const nodePath = yield* stableNode(node);
    yield* fileSystem.writeFileString(
      paths.command,
      `#!/bin/sh\nexec "${nodePath}" "${paths.program}" "$@"\n`,
    );
    yield* fileSystem.chmod(paths.command, PROGRAM_MODE);
    return { launcher: launcher(paths, nodePath) };
  });

const nixWrapper = (paths: DevPaths, storeProgram: string, node: string) =>
  paths.kind === "binary"
    ? `#!/bin/sh\nexec "${storeProgram}" "$@"\n`
    : `#!/bin/sh\nexec "${node}" "${storeProgram}" "$@"\n`;

// A copy of a store program would outlive the flake's version, so the command points at the
// store path `start` ran from; the next `start` from a newer flake points it there instead.
const installFromNix = (paths: DevPaths, storeProgram: string, node: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const nodePath = yield* stableNode(node);
    yield* writeAtomic(paths.command, nixWrapper(paths, storeProgram, nodePath), {
      mode: PROGRAM_MODE,
    });
    yield* fileSystem.remove(paths.bundle, { force: true });
    return { launcher: [paths.command] };
  });

export const install = Effect.fn("install")(function* (
  paths: DevPaths,
  program: string = runningProgram(),
  node: string = process.execPath,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const source = yield* fileSystem.realPath(program);
  yield* fileSystem.makeDirectory(paths.bin, { recursive: true });
  const storeProgram = yield* nixStoreProgram(source);
  if (storeProgram) return yield* installFromNix(paths, storeProgram, node);
  if (paths.kind === "binary") return yield* installBinary(paths, source);
  return yield* installBundle(paths, source, node);
}, Effect.orDie);

export const programHash = Effect.fn("programHash")(function* (paths: DevPaths) {
  const bytes = yield* readBytesIfPresent(paths.program);
  return bytes ? createHash("sha256").update(bytes).digest("hex") : "";
});
