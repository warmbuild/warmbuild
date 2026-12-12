import { join } from "node:path";
import { Effect } from "effect";
import { readTextIfPresent } from "@warmbuild/core/files";
import { outputIfSucceeds } from "@warmbuild/core/process/run-command";

const SKIP = new Set([
  ".git",
  "node_modules",
  "DerivedData",
  ".build",
  "build",
  "Pods",
  "Carthage",
  ".swiftpm",
  ".worktrees",
  ".claude",
  ".herdr",
]);

const GIT_TIMEOUT = "10 seconds";

export const PROJECT_PATTERNS = ["*project.yml", "*.xcodeproj/project.pbxproj"];

export const git = (dir: string, args: ReadonlyArray<string>) =>
  outputIfSucceeds("git", ["-C", dir, ...args], { timeout: GIT_TIMEOUT });

const skipped = (relativePath: string) => relativePath.split("/").some((part) => SKIP.has(part));

export const tracked = (checkout: string, patterns: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const args = [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      ...patterns,
    ];
    const output = yield* git(checkout, args);
    return (output ?? "").split("\0").filter((path) => path !== "" && !skipped(path));
  });

export const readIn = (checkout: string, relativePath: string) =>
  readTextIfPresent(join(checkout, relativePath));

export const projectFiles = Effect.fn("projectFiles")(function* (checkout: string) {
  return yield* tracked(checkout, PROJECT_PATTERNS);
});
