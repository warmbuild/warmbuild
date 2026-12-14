import { Effect, Path } from "effect";
import { exists } from "@warmbuild/core/files";
import { gitIfSucceeds } from "@warmbuild/selection/git/git-command";
import { changedPaths } from "@warmbuild/selection/git/git";

export interface ChangedFile {
  ranges: Array<[number, number]>;
  added: boolean;
}

const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;
const PACKAGE_MANIFEST = /(^|\/)Package(@swift-[\d.]+)?\.swift$/;

export const isSwiftSource = (path: string) =>
  path.endsWith(".swift") && !PACKAGE_MANIFEST.test(path);

const hunkRange = (line: string): [number, number] | undefined => {
  const match = HUNK.exec(line);
  if (!match) return undefined;
  const start = Number(match[1]);
  const count = match[2] === undefined ? 1 : Number(match[2]);
  return count > 0 ? [start, start + count - 1] : undefined;
};

const NEW_FILE_HEADER = "+++ b/";

interface DiffCursor {
  current: ChangedFile | null;
  fromNull: boolean;
}

const startFile = (files: Map<string, ChangedFile>, cursor: DiffCursor, line: string) => {
  const path = line.startsWith(NEW_FILE_HEADER) ? line.slice(NEW_FILE_HEADER.length) : "";
  if (!path) {
    cursor.current = null;
    return;
  }
  const file: ChangedFile = { ranges: [], added: cursor.fromNull };
  cursor.current = file;
  files.set(path, file);
};

const addHunk = (cursor: DiffCursor, line: string) => {
  if (!cursor.current) return;
  const range = hunkRange(line);
  if (range) cursor.current.ranges.push(range);
};

const readDiffLine = (files: Map<string, ChangedFile>, cursor: DiffCursor, line: string) => {
  if (line.startsWith("--- ")) {
    cursor.fromNull = line === "--- /dev/null";
    return;
  }
  if (line.startsWith("+++ ")) {
    startFile(files, cursor, line);
    return;
  }
  if (line.startsWith("@@ ")) addHunk(cursor, line);
};

export const changedRanges = (diff: string): Map<string, ChangedFile> => {
  const files = new Map<string, ChangedFile>();
  const cursor: DiffCursor = { current: null, fromNull: false };
  for (const line of diff.split("\n")) readDiffLine(files, cursor, line);
  return files;
};

const presentPaths = Effect.fnUntraced(function* (repo: string, paths: ReadonlyArray<string>) {
  const pathService = yield* Path.Path;
  const present = yield* Effect.forEach(paths, (path) => exists(pathService.join(repo, path)));
  return paths.filter((_, index) => present[index]);
});

const swiftRanges = Effect.fnUntraced(function* (
  repo: string,
  base: string,
  swift: ReadonlyArray<string>,
) {
  const diffArgs = ["diff", "-U0", "--no-renames", "--no-color", base, "HEAD", "--", ...swift];
  const diff = yield* gitIfSucceeds(repo, diffArgs);
  return changedRanges(diff ?? "");
});

export const changedSwiftFiles = Effect.fn("changedSwiftFiles")(function* (
  repo: string,
  base: string,
) {
  const changed = yield* changedPaths(repo, base, false);
  const swift = yield* presentPaths(repo, changed.filter(isSwiftSource));
  if (swift.length === 0) return { swift, files: {} };
  const ranges = yield* swiftRanges(repo, base, swift);
  const noRanges: ChangedFile = { ranges: [], added: false };
  const files = Object.fromEntries(swift.map((path) => [path, ranges.get(path) ?? noRanges]));
  return { swift, files };
});
