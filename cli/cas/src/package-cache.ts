import { dirname, join, relative } from "node:path";
import { Protocol } from "@warmbuild/api";
import { Console, Effect, FileSystem, Layer, Schema } from "effect";
import { sha256 } from "./cas.ts";
import { defaultRoots, findDerivedData } from "@warmbuild/xcode/derived-data";
import {
  buildName,
  githubJob,
  githubRepository,
  githubWorkflow,
  home,
  runnerTemp,
} from "@warmbuild/core/environment-variables";
import { exists, modifiedAt, namesIn } from "@warmbuild/core/files";
import { pack, unpack } from "@warmbuild/core/packing";
import { defaultRemoteOptions, Remote } from "./remote.ts";
import { commandOutput } from "@warmbuild/core/run-command";
import { Stats } from "./stats.ts";
import { resolvedFilesIn } from "@warmbuild/xcode/swift-packages";
import { environmentTransport, Transport } from "./transport.ts";

// Before Xcode starts to build on a fresh runner it resolves the project's Swift packages:
// clones each one, checks out the pinned versions and unpacks binary artifacts into DerivedData's
// SourcePackages. That takes a minute or more, a quarter of a build that is otherwise served
// from the cache. A job that may write saves the SourcePackages it ended with, and the next job
// of the same build with the same pins puts it back where it was before xcodebuild runs; Xcode
// then finds every package resolved.
//
// The archive is a tar cut into pieces, each stored as an object under its SHA-256, and a list
// that names the pieces and the directory. The API keeps lists per repository (Op.GetList), so
// only this repository's own trusted builds decide what is unpacked on its runners. A piece that
// has expired makes the restore a miss, and the next job that may write saves the archive again.

const { Op, Status } = Protocol;

const ARCHIVE_VERSION = "warmbuild source packages 1";
const PACKAGES_DIRECTORY = "SourcePackages";
// What says that Xcode finished resolving into a SourcePackages directory.
const RESOLVED_STATE = "workspace-state.json";
const PIECES_FIELD = "pieces";
const PATH_FIELD = "path";
// Six pieces fit one batch response (Limits.maxResponseBytes) with room to spare.
const PIECE_MEGABYTES = 4;
// Letters in a piece's file name: 26³ pieces cover any archive below the limit.
const PIECE_SUFFIX_LETTERS = 3;
// Larger checkouts cost more to move than resolving them does; such a project keeps resolving.
const MAX_ARCHIVE_BYTES = 3 * 1024 * 1024 * 1024;
// Pieces held in memory at once while they travel.
const PIECES_AT_ONCE = 24;
// tar over a gigabyte of small files takes seconds; one that takes this long is stuck.
const TAR_TIMEOUT = "90 seconds";
// Filesystems that keep modification times to the second (HFS+, some network volumes) may date a
// file written in the job's first second just before the job's own clock said it started.
const MTIME_SLACK_MS = 2000;
// A pipeline whose failure in any command fails the whole.
const BASH_PIPE = ["-o", "pipefail", "-c"];

const EMPTY = new Uint8Array(0);

const megabytes = (bytes: number) => `${Math.round(bytes / 1e6)} MB`;
const secondsSince = (started: number) => ((Date.now() - started) / 1000).toFixed(1);

// The key of the archive: the build (two jobs of a workflow may keep DerivedData in different
// places) and what the checkout pins. Undefined outside GitHub Actions, and when the checkout
// commits no Package.resolved, so nothing says which packages it needs.
const archiveKey = (workspace: string) =>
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

interface Archive {
  readonly path: string;
  readonly pieces: ReadonlyArray<Uint8Array>;
}

const encodeArchive = (archive: Archive) => {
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

// The saved archive under the key, if there is one this session may read.
const savedArchive = (key: Uint8Array) =>
  Effect.gen(function* () {
    const remote = yield* Remote;
    const result = yield* remote.run({ op: Op.GetList, key, body: EMPTY }, true);
    if (result.status !== Status.Ok) return undefined;
    return yield* Effect.try(() => decodeArchive(result.body)).pipe(
      Effect.orElseSucceed(() => undefined),
    );
  });

// Where a job may have its DerivedData: below the runner's temporary directory, the home
// directory or the checkout. An archive that names any other place is not unpacked.
const allowedPath = (path: string, workspace: string) =>
  Effect.gen(function* () {
    const roots = [yield* runnerTemp, yield* home, workspace].filter((root) => !!root);
    const inside = roots.some((root) => path.startsWith(`${root}/`));
    const plain = !path.split("/").includes("..");
    return inside && plain && path.endsWith(`/${PACKAGES_DIRECTORY}`);
  });

const pieceFile = (directory: string, index: number) =>
  join(directory, `piece-${String(index).padStart(6, "0")}`);

// A piece that is gone, is not what its id says, or could not be written.
class PieceLost extends Schema.TaggedError<PieceLost>()("PieceLost", {}) {}

// One piece from the remote tier into a file.
const fetchPiece = (id: Uint8Array, file: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const remote = yield* Remote;
    const result = yield* remote.run({ op: Op.GetPacked, key: id, body: EMPTY }, true);
    const bytes = result.status === Status.Ok ? yield* unpack(result.body) : undefined;
    if (!bytes || !Protocol.equalBytes(sha256(bytes), id)) return yield* new PieceLost();
    yield* fileSystem.writeFile(file, bytes);
    return bytes.length;
  });

// Unpacks the pieces beside the target and moves the directory into place, so Xcode never
// sees half of it. tar refuses entries that would land outside the staging directory.
const unpackInto = (target: string, pieces: string, count: number) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const staging = `${target}.warmbuild-${process.pid}`;
    yield* fileSystem.makeDirectory(staging, { recursive: true });
    const files = Array.from({ length: count }, (_, index) => pieceFile(pieces, index));
    const script = 'staging="$1"; shift; cat "$@" | tar -xf - -C "$staging"';
    yield* commandOutput("/bin/bash", [...BASH_PIPE, script, "bash", staging, ...files], {
      timeout: TAR_TIMEOUT,
    });
    yield* fileSystem.rename(join(staging, PACKAGES_DIRECTORY), target);
    yield* fileSystem.remove(staging, { recursive: true, force: true });
  });

// What `restorePackages` does, against any remote tier; the result says what happened.
export const restoreArchive = (workspace: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const started = Date.now();
    const key = yield* archiveKey(workspace);
    if (key === undefined) return "no Package.resolved in the checkout; packages are not cached";
    const archive = yield* savedArchive(key);
    if (!archive) return "no Swift packages saved for these pins yet";
    if (!(yield* allowedPath(archive.path, workspace))) {
      return `the saved Swift packages name ${archive.path}, which is not this job's to fill`;
    }
    if (yield* exists(archive.path)) return "this machine has its Swift packages already";
    const pieces = yield* fileSystem.makeTempDirectoryScoped({ prefix: "warmbuild-packages-" });
    const sizes = yield* Effect.forEach(
      archive.pieces,
      (id, index) => fetchPiece(id, pieceFile(pieces, index)),
      { concurrency: PIECES_AT_ONCE },
    );
    yield* fileSystem.makeDirectory(dirname(archive.path), { recursive: true });
    yield* unpackInto(archive.path, pieces, archive.pieces.length);
    const bytes = sizes.reduce((sum, size) => sum + size, 0);
    return `Swift packages restored (${megabytes(bytes)} in ${secondsSince(started)}s)`;
  });

// Resolved by this job: on a runner that keeps its home directory, an earlier job (a fork's pull
// request on a self-hosted Mac) may have left a SourcePackages, even one dated in the future so it
// sorts first; a job that may write must not save that for every fresh runner to unpack.
const resolvedDuringJob = (modified: number, since: number, now: number) =>
  modified > 0 && modified >= since - MTIME_SLACK_MS && modified <= now + MTIME_SLACK_MS;

// The SourcePackages directory Xcode resolved into last during this job, among its DerivedData.
const resolvedPackages = (workspace: string, since: number) =>
  Effect.gen(function* () {
    const derived = yield* findDerivedData(yield* defaultRoots(workspace));
    const candidates = derived.map((directory) => join(directory, PACKAGES_DIRECTORY));
    const dated = yield* Effect.forEach(candidates, (path) =>
      Effect.map(modifiedAt(join(path, RESOLVED_STATE)), (modified) => ({ path, modified })),
    );
    const now = Date.now();
    const resolved = dated.filter((candidate) => resolvedDuringJob(candidate.modified, since, now));
    resolved.sort((one, other) => other.modified - one.modified);
    return resolved[0]?.path;
  });

// Cuts the directory into piece files; returns them in order.
const cutIntoPieces = (packages: string, pieces: string) =>
  Effect.gen(function* () {
    const split = `split -a ${PIECE_SUFFIX_LETTERS} -b ${PIECE_MEGABYTES}m - "$prefix"`;
    const script = `parent="$1"; prefix="$2"; tar -cf - -C "$parent" "$3" | ${split}`;
    const prefix = join(pieces, "piece-");
    const args = [...BASH_PIPE, script, "bash", dirname(packages), prefix, PACKAGES_DIRECTORY];
    yield* commandOutput("/bin/bash", args, { timeout: TAR_TIMEOUT });
    return [...(yield* namesIn(pieces))].sort().map((name) => join(pieces, name));
  });

// One piece file into the remote tier; its id, or a failure when the write was lost.
const storePiece = (file: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const remote = yield* Remote;
    const bytes = yield* fileSystem.readFile(file);
    const id = sha256(bytes);
    const result = yield* remote.run({ op: Op.PutPacked, key: id, body: yield* pack(bytes) });
    if (result.status !== Status.Ok) return yield* new PieceLost();
    return { id, bytes: bytes.length };
  });

const totalSize = (files: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const infos = yield* Effect.forEach(files, (file) => fileSystem.stat(file));
    return infos.reduce((sum, info) => sum + Number(info.size), 0);
  });

// What `savePackages` does, against any remote tier; the result says what happened. `since` is
// when the job started (Unix ms): only packages resolved after it are saved.
export const saveArchive = (workspace: string, since: number) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const remote = yield* Remote;
    const transport = yield* Transport;
    const started = Date.now();
    const key = yield* archiveKey(workspace);
    if (key === undefined) return "no Package.resolved in the checkout";
    if (!(yield* transport.canWrite)) return "this job may not write; Swift packages not saved";
    if (yield* savedArchive(key)) return "Swift packages are saved already";
    const packages = yield* resolvedPackages(workspace, since);
    if (packages === undefined) return "this job resolved no Swift packages to save";
    if (!(yield* allowedPath(packages, workspace))) return `${packages} is not saved`;
    const pieces = yield* fileSystem.makeTempDirectoryScoped({ prefix: "warmbuild-packages-" });
    const files = yield* cutIntoPieces(packages, pieces);
    const bytes = yield* totalSize(files);
    if (bytes > MAX_ARCHIVE_BYTES) {
      return `the Swift packages are ${megabytes(bytes)}, too large to save`;
    }
    const stored = yield* Effect.forEach(files, storePiece, { concurrency: PIECES_AT_ONCE });
    const list = encodeArchive({ path: packages, pieces: stored.map((piece) => piece.id) });
    const written = yield* remote.run({ op: Op.PutList, key, body: list });
    if (written.status !== Status.Ok) return "the Swift packages could not be saved";
    return `Swift packages saved (${megabytes(bytes)} in ${secondsSince(started)}s)`;
  });

const remoteLayer = (url: string) => {
  const base = Layer.mergeAll(Stats.layer, environmentTransport(url));
  return Remote.layer(defaultRemoteOptions).pipe(Layer.provideMerge(base));
};

// Neither ever fails a job: whatever goes wrong, the build resolves its packages as before.
const reported = <R>(work: Effect.Effect<string, unknown, R>, url: string) =>
  work.pipe(
    Effect.scoped,
    Effect.provide(remoteLayer(url)),
    Effect.catchCause((cause) => Effect.succeed(`Swift packages skipped: ${String(cause)}`)),
    Effect.flatMap((message) => Console.log(`warmbuild: ${message}`)),
  );

// Puts the saved SourcePackages back where the last build of these pins had it.
export const restorePackages = Effect.fn("restorePackages")(function* (
  workspace: string,
  url: string,
) {
  yield* reported(restoreArchive(workspace), url);
});

// Saves the SourcePackages this job resolved, unless its pins are saved already.
export const savePackages = Effect.fn("savePackages")(function* (
  workspace: string,
  url: string,
  since: number,
) {
  yield* reported(saveArchive(workspace, since), url);
});
