import { dirname, join } from "node:path";
import { Protocol } from "@warmbuild/api";
import { Console, Effect, FileSystem, Layer } from "effect";
import { defaultRoots, findDerivedData } from "@warmbuild/xcode/derived-data";
import { exists, modifiedAt, namesIn } from "@warmbuild/core/files";
import { pack, unpack } from "@warmbuild/core/packing";
import { commandOutput } from "@warmbuild/core/process/run-command";
import { sha256 } from "./cas-keys.ts";
import { environmentTransport } from "./transport/http-transport.ts";
import {
  allowedPath,
  archiveKey,
  EMPTY,
  encodeArchive,
  megabytes,
  PACKAGES_DIRECTORY,
  PieceLost,
  pieceFile,
  savedArchive,
  secondsSince,
} from "./package-archive.ts";
import { defaultRemoteOptions, Remote } from "./remote.ts";
import { Stats } from "./stats.ts";
import { Transport } from "./transport/transport.ts";

const { Op, Status } = Protocol;

const RESOLVED_STATE = "workspace-state.json";
// Six pieces fit one batch response (Limits.maxResponseBytes) with room to spare.
const PIECE_MEGABYTES = 4;
const PIECE_SUFFIX_LETTERS = 3;
const MAX_ARCHIVE_BYTES = 3 * 1024 * 1024 * 1024;
const PIECES_AT_ONCE = 24;
const TAR_TIMEOUT = "90 seconds";
// Filesystems that keep modification times to the second (HFS+, some network volumes) may date a
// file written in the job's first second just before the job's own clock said it started.
const MTIME_SLACK_MS = 2000;
const BASH_PIPE = ["-o", "pipefail", "-c"];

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

export const restoreArchive = (workspace: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const started = Date.now();
    const key = yield* archiveKey(workspace);
    if (key === undefined) return "no Package.resolved in the checkout; packages are not cached";
    const archive = yield* savedArchive(key);
    if (!archive) return "no Swift packages saved for these pins yet";
    const fillable = yield* allowedPath(archive.path, workspace);
    if (!fillable) {
      return `the saved Swift packages name ${archive.path}, which is not this job's to fill`;
    }
    const present = yield* exists(archive.path);
    if (present) return "this machine has its Swift packages already";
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

// An earlier job on a self-hosted runner (a fork's pull request) may have left a SourcePackages
// dated in the future: a job that may write must not save that for every fresh runner.
const resolvedDuringJob = (modified: number, since: number, now: number) =>
  modified > 0 && modified >= since - MTIME_SLACK_MS && modified <= now + MTIME_SLACK_MS;

const resolvedPackages = (workspace: string, since: number) =>
  Effect.gen(function* () {
    const roots = yield* defaultRoots(workspace);
    const derived = yield* findDerivedData(roots);
    const candidates = derived.map((directory) => join(directory, PACKAGES_DIRECTORY));
    const dated = yield* Effect.forEach(candidates, (path) =>
      Effect.map(modifiedAt(join(path, RESOLVED_STATE)), (modified) => ({ path, modified })),
    );
    const now = Date.now();
    const resolved = dated.filter((candidate) => resolvedDuringJob(candidate.modified, since, now));
    resolved.sort((one, other) => other.modified - one.modified);
    return resolved[0]?.path;
  });

const cutIntoPieces = (packages: string, pieces: string) =>
  Effect.gen(function* () {
    const split = `split -a ${PIECE_SUFFIX_LETTERS} -b ${PIECE_MEGABYTES}m - "$prefix"`;
    const script = `parent="$1"; prefix="$2"; tar -cf - -C "$parent" "$3" | ${split}`;
    const prefix = join(pieces, "piece-");
    const args = [...BASH_PIPE, script, "bash", dirname(packages), prefix, PACKAGES_DIRECTORY];
    yield* commandOutput("/bin/bash", args, { timeout: TAR_TIMEOUT });
    const names = yield* namesIn(pieces);
    return [...names].sort().map((name) => join(pieces, name));
  });

const storePiece = (file: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const remote = yield* Remote;
    const bytes = yield* fileSystem.readFile(file);
    const id = sha256(bytes);
    const packed = yield* pack(bytes);
    const result = yield* remote.run({ op: Op.PutPacked, key: id, body: packed });
    if (result.status !== Status.Ok) return yield* new PieceLost();
    return { id, bytes: bytes.length };
  });

const totalSize = (files: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const infos = yield* Effect.forEach(files, (file) => fileSystem.stat(file));
    return infos.reduce((sum, info) => sum + Number(info.size), 0);
  });

export const saveArchive = (workspace: string, since: number) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const remote = yield* Remote;
    const transport = yield* Transport;
    const started = Date.now();
    const key = yield* archiveKey(workspace);
    if (key === undefined) return "no Package.resolved in the checkout";
    const canWrite = yield* transport.canWrite;
    if (!canWrite) return "this job may not write; Swift packages not saved";
    const saved = yield* savedArchive(key);
    if (saved) return "Swift packages are saved already";
    const packages = yield* resolvedPackages(workspace, since);
    if (packages === undefined) return "this job resolved no Swift packages to save";
    const savable = yield* allowedPath(packages, workspace);
    if (!savable) return `${packages} is not saved`;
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

const skipped = (cause: unknown) => Effect.succeed(`Swift packages skipped: ${String(cause)}`);

const reported = Effect.fnUntraced(function* <R>(
  work: Effect.Effect<string, unknown, R>,
  url: string,
) {
  const message = yield* work.pipe(
    Effect.scoped,
    Effect.provide(remoteLayer(url)),
    Effect.catchCause(skipped),
  );
  yield* Console.log(`warmbuild: ${message}`);
});

export const restorePackages = Effect.fn("restorePackages")(function* (
  workspace: string,
  url: string,
) {
  yield* reported(restoreArchive(workspace), url);
});

export const savePackages = Effect.fn("savePackages")(function* (
  workspace: string,
  url: string,
  since: number,
) {
  yield* reported(saveArchive(workspace, since), url);
});
