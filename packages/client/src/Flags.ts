import { lstatSync, mkdirSync, readlinkSync, renameSync, symlinkSync } from "node:fs";
import { dirname, resolve } from "node:path";

// Every machine maps its checkout to this one path, so cache keys do not depend on where the
// checkout is, and a symlink from here to the checkout keeps #filePath, #file and debug info
// pointing at real files (tests that read or write next to their sources need that).
export const SOURCE_ROOT = "/tmp/warmbuild/src";
// Build products are mapped the same way. These paths only appear in debug info and diagnostics,
// so they need no link.
export const DERIVED_ROOT = "/tmp/warmbuild/derived";

export type LinkResult = { readonly linked: true } | { readonly linked: false; readonly reason: string };

// Points SOURCE_ROOT at `workspace`: creates the link, or replaces a link left by an earlier
// build. A real file or directory there is never touched.
export const linkSourceRoot = (workspace: string, root = SOURCE_ROOT): LinkResult => {
  const target = resolve(workspace);
  try {
    mkdirSync(dirname(root), { recursive: true });
    let existing: ReturnType<typeof lstatSync> | undefined;
    try {
      existing = lstatSync(root);
    } catch {
      existing = undefined;
    }
    if (existing && !existing.isSymbolicLink()) return { linked: false, reason: `${root} exists and is not a symlink` };
    if (existing && readlinkSync(root) === target) return { linked: true };
    // Swap atomically: a build that already resolved the old link is not left without one.
    const temp = `${root}.${process.pid}.tmp`;
    symlinkSync(target, temp);
    renameSync(temp, root);
    return { linked: true };
  } catch (e) {
    return { linked: false, reason: String(e instanceof Error ? e.message : e) };
  }
};

// The xcodebuild build settings that route Xcode's compilation cache through the server.
// `sourceRoot` is where the workspace is mapped: SOURCE_ROOT when linkSourceRoot succeeded.
// Without it the workspace keeps its real path: builds still hit across runs in the same
// directory, and #filePath stays correct.
export const xcodebuildSettings = (options: {
  readonly socket: string;
  readonly casPath: string;
  readonly workspace: string;
  readonly sourceRoot?: string | undefined;
  // More checkouts mapped to the same root: a developer's other worktrees. The prefix maps are not
  // part of the cache keys, only how paths in them are rewritten, so extra entries change nothing
  // for builds in other directories.
  readonly otherWorkspaces?: ReadonlyArray<string> | undefined;
}) => {
  const sourceRoot = options.sourceRoot;
  // Longest first: a worktree nested inside another checkout must match before its parent.
  const workspaces = sourceRoot
    ? [...new Set([options.workspace, ...(options.otherWorkspaces ?? [])])]
        .filter((w) => w !== sourceRoot)
        .sort((a, b) => b.length - a.length)
    : [];
  const maps = [
    `$(PROJECT_TEMP_DIR)=${DERIVED_ROOT}/temp`,
    `$(BUILT_PRODUCTS_DIR)=${DERIVED_ROOT}/products`,
    `$(OBJROOT)/../..=${DERIVED_ROOT}/root`,
    ...workspaces.map((w) => `${w}=${sourceRoot}`),
  ].join(" ");
  return [
    "COMPILATION_CACHE_ENABLE_CACHING=YES",
    `COMPILATION_CACHE_CAS_PATH=${options.casPath}`,
    "COMPILATION_CACHE_ENABLE_PLUGIN=YES",
    `COMPILATION_CACHE_REMOTE_SERVICE_PATH=${options.socket}`,
    "COMPILATION_CACHE_ENABLE_DETACHED_KEY_QUERIES=YES",
    // SDK and toolchain paths to canonical names.
    "SWIFT_ENABLE_PREFIX_MAPPING=YES",
    "CLANG_ENABLE_PREFIX_MAPPING=YES",
    // Xcode's own project mapping rewrites the project directory to a path that does not exist,
    // which breaks #filePath; the explicit maps below cover what it would.
    "SWIFT_ENABLE_PROJECT_PREFIX_MAPPING=NO",
    "CLANG_ENABLE_PROJECT_PREFIX_MAPPING=NO",
    `SWIFT_OTHER_PREFIX_MAPPINGS=${maps}`,
    `CLANG_OTHER_PREFIX_MAPPINGS=${maps}`,
    "CLANG_MODULES_BUILD_SESSION_FILE=",
  ];
};
