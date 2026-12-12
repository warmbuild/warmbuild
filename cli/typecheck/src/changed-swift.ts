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

export const changedRanges = (diff: string): Map<string, ChangedFile> => {
  const files = new Map<string, ChangedFile>();
  let current: ChangedFile | null = null;
  let fromNull = false;
  for (const line of diff.split("\n")) {
    if (line.startsWith("--- ")) {
      fromNull = line === "--- /dev/null";
    } else if (line.startsWith("+++ ")) {
      const path = line.startsWith("+++ b/") ? line.slice("+++ b/".length) : null;
      current = path ? { ranges: [], added: fromNull } : null;
      if (path && current) files.set(path, current);
    } else if (line.startsWith("@@ ") && current) {
      const range = hunkRange(line);
      if (range) current.ranges.push(range);
    }
  }
  return files;
};

export const changedSwiftFiles = (repo: string, base: string) =>
  Effect.gen(function* () {
    const pathService = yield* Path.Path;
    const changed = (yield* changedPaths(repo, base, false)).filter(isSwiftSource);
    const present = yield* Effect.forEach(changed, (path) => exists(pathService.join(repo, path)));
    const swift = changed.filter((_, index) => present[index]);
    if (swift.length === 0) return { swift, files: {} };
    const diffArgs = ["diff", "-U0", "--no-renames", "--no-color", base, "HEAD", "--", ...swift];
    const ranges = changedRanges((yield* gitIfSucceeds(repo, diffArgs)) ?? "");
    const noRanges: ChangedFile = { ranges: [], added: false };
    const files = Object.fromEntries(swift.map((path) => [path, ranges.get(path) ?? noRanges]));
    return { swift, files };
  });
