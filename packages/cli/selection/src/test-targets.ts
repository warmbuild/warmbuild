import { basename, dirname } from "node:path";

const TEST_DIRECTORY = /Tests$/;

const ancestors = (path: string): Array<string> => {
  const dirs: Array<string> = [];
  let dir = dirname(path);
  while (dir !== "." && dir !== "") {
    dirs.push(dir);
    dir = dirname(dir);
  }
  return dirs;
};

export const targetOf = (path: string, targets: ReadonlyMap<string, string>): string => {
  for (const dir of ancestors(path)) {
    const named = targets.get(dir);
    if (named) return named;
    if (TEST_DIRECTORY.test(basename(dir))) return basename(dir);
  }
  return basename(dirname(path));
};

export const testDirOf = (path: string, targets: ReadonlyMap<string, string>): string | null => {
  const isTestDir = (dir: string) => targets.has(dir) || TEST_DIRECTORY.test(basename(dir));
  return ancestors(path).find(isTestDir) ?? null;
};
