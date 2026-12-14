import { join, relative } from "node:path";
import { Protocol } from "@warmbuild/api";
import { Effect, FileSystem, Schema } from "effect";
import {
  buildName,
  githubJob,
  githubRepository,
  githubWorkflow,
  home,
  runnerTemp,
} from "@warmbuild/core/environment-variables";
import { realPathIfPresent } from "@warmbuild/core/files";
import { resolvedFilesIn } from "@warmbuild/xcode/swift-packages";
import { sha256 } from "./cas-keys.ts";
import { Remote } from "./remote.ts";

const { Op, Status } = Protocol;

const ARCHIVE_VERSION = "warmbuild source packages 1";
export const PACKAGES_DIRECTORY = "SourcePackages";
const PIECES_FIELD = "pieces";
const PATH_FIELD = "path";
export const EMPTY = new Uint8Array(0);

export class PieceLost extends Schema.TaggedError<PieceLost>()("PieceLost", {}) {}

export interface Archive {
  readonly path: string;
  readonly pieces: ReadonlyArray<Uint8Array>;
}

export const megabytes = (bytes: number) => `${Math.round(bytes / 1e6)} MB`;
export const secondsSince = (started: number) => ((Date.now() - started) / 1000).toFixed(1);

export const archiveKey = (workspace: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const repository = yield* githubRepository;
    const workflow = yield* githubWorkflow;
    const name = (yield* buildName) ?? (yield* githubJob);
    if (!repository || !workflow || !name) return undefined;
    const files = [...(yield* resolvedFilesIn(workspace))].sort();
    if (files.length === 0) return undefined;
    const contents = yield* Effect.forEach(files, (file) => fileSystem.readFileString(file));
    const pinned = files.map((file, index) => [relative(workspace, file), contents[index]]);
    return sha256(JSON.stringify([ARCHIVE_VERSION, repository, workflow, name, pinned]));
  }).pipe(Effect.orElseSucceed(() => undefined));

export const encodeArchive = (archive: Archive) => {
  const joined = new Uint8Array(archive.pieces.length * Protocol.KEY_BYTES);
  archive.pieces.forEach((id, index) => joined.set(id, index * Protocol.KEY_BYTES));
  const path = new TextEncoder().encode(archive.path);
  return Protocol.encodeKv(
    new Map([
      [PIECES_FIELD, joined],
      [PATH_FIELD, path],
    ]),
  );
};

const decodeArchive = (list: Uint8Array): Archive | undefined => {
  const fields = Protocol.decodeKv(list);
  const joined = fields.get(PIECES_FIELD);
  const path = fields.get(PATH_FIELD);
  if (!joined || !path || joined.length === 0) return undefined;
  if (joined.length % Protocol.KEY_BYTES !== 0) return undefined;
  const pieces = Array.from({ length: joined.length / Protocol.KEY_BYTES }, (_, index) =>
    joined.subarray(index * Protocol.KEY_BYTES, (index + 1) * Protocol.KEY_BYTES),
  );
  return { path: new TextDecoder().decode(path), pieces };
};

export const savedArchive = (key: Uint8Array) =>
  Effect.gen(function* () {
    const remote = yield* Remote;
    const result = yield* remote.run({ op: Op.GetList, key, body: EMPTY }, true);
    if (result.status !== Status.Ok) return undefined;
    return yield* Effect.try(() => decodeArchive(result.body)).pipe(
      Effect.orElseSucceed(() => undefined),
    );
  });

const isSet = (root: string | undefined): root is string => !!root;

// A runner directory may be reached through a symlink (macOS's /var -> /private/var, a
// self-hosted runner's RUNNER_TEMP or HOME), so a path may arrive in either spelling of its root.
const spellingsOf = (root: string) =>
  Effect.gen(function* () {
    const real = yield* realPathIfPresent(root);
    return real ? [root, real] : [root];
  });

const allowedRoots = (workspace: string) =>
  Effect.gen(function* () {
    const given = [yield* runnerTemp, yield* home, workspace].filter(isSet);
    const spellings = yield* Effect.forEach(given, spellingsOf);
    return spellings.flat();
  });

export const allowedPath = (path: string, workspace: string) =>
  Effect.gen(function* () {
    const roots = yield* allowedRoots(workspace);
    const inside = roots.some((root) => path.startsWith(`${root}/`));
    const plain = !path.split("/").includes("..");
    return inside && plain && path.endsWith(`/${PACKAGES_DIRECTORY}`);
  });

export const pieceFile = (directory: string, index: number) =>
  join(directory, `piece-${String(index).padStart(6, "0")}`);
