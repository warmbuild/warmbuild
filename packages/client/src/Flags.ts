import { chmodSync, lstatSync, mkdirSync, readlinkSync, renameSync, symlinkSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { upFrom } from "./Worktrees.ts";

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
    const parent = dirname(root);
    mkdirSync(parent, { recursive: true, mode: 0o700 });
    // The directory is in /tmp, where any account can create it first. Whoever owns it decides
    // where the link points, so it must be this user's and closed to the others.
    const dir = lstatSync(parent);
    const uid = process.getuid?.();
    if (!dir.isDirectory()) return { linked: false, reason: `${parent} is not a directory` };
    if (uid !== undefined && dir.uid !== uid) return { linked: false, reason: `${parent} belongs to another user` };
    // Ours but open (made under a loose umask, or by an earlier version): close it.
    if ((dir.mode & 0o022) !== 0) chmodSync(parent, 0o700);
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

// The settings that turn a project's position in its checkout into the checkout root, for a Mac
// with many worktrees: `projects` maps each linked project's PROJECT_NAME to its directory relative
// to the checkout root (SRCROOT for its targets). Every build then maps its own checkout to
// SOURCE_ROOT, whichever worktree it runs in, and only its own: Xcode maps paths back through the
// same list, so one build must never see another checkout mapped to the same root. A project that is
// not listed keeps its own paths.
export const UNMAPPED = "/dev/null/warmbuild-unmapped";
export const checkoutSettings = (projects: ReadonlyMap<string, string>) => [
  ...[...projects].map(([name, dir]) => `WARMBUILD_ROOT_${name}=$(SRCROOT)${upFrom(dir)}`),
  `WARMBUILD_CHECKOUT_RAW=$(WARMBUILD_ROOT_$(PROJECT_NAME):default=${UNMAPPED})`,
  "WARMBUILD_CHECKOUT=$(WARMBUILD_CHECKOUT_RAW:standardizepath)",
];

// The xcodebuild build settings that route Xcode's compilation cache through the server.
// `sourceRoot` is where the workspace is mapped: SOURCE_ROOT when linkSourceRoot succeeded.
// Without it the workspace keeps its real path: builds still hit across runs in the same
// directory, and #filePath stays correct. With `projects` (a developer's Mac) each build maps its
// own checkout, found from SRCROOT (checkoutSettings), instead of `workspace`.
export const xcodebuildSettings = (options: {
  readonly socket: string;
  readonly casPath: string;
  readonly workspace: string;
  readonly sourceRoot?: string | undefined;
  readonly projects?: ReadonlyMap<string, string> | undefined;
}) => {
  const sourceRoot = options.sourceRoot;
  const checkout = options.projects
    ? "$(WARMBUILD_CHECKOUT)"
    : sourceRoot && sourceRoot !== options.workspace
      ? options.workspace
      : undefined;
  const target = options.projects ? SOURCE_ROOT : sourceRoot;
  // DerivedData: the project's intermediates and products, Xcode's shared module cache (outside a
  // project's DerivedData folder unless -derivedDataPath puts it inside), and the folder itself
  // (SourcePackages, explicit modules). OBJROOT/../.. is standardized: the compilers match
  // prefixes as text, so a path with `..` in it would never match. Each target appears once: Xcode
  // also maps paths back, so a second map to the same root (/private/tmp/… beside /tmp/…) sends
  // them to the wrong place.
  const maps = [
    `$(PROJECT_TEMP_DIR)=${DERIVED_ROOT}/temp`,
    `$(BUILT_PRODUCTS_DIR)=${DERIVED_ROOT}/products`,
    `$(MODULE_CACHE_DIR)=${DERIVED_ROOT}/root/ModuleCache.noindex`,
    `$(WARMBUILD_DERIVED_DATA)=${DERIVED_ROOT}/root`,
    ...(checkout && target ? [`${checkout}=${target}`] : []),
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
    "WARMBUILD_DERIVED_DATA_RAW=$(OBJROOT)/../..",
    "WARMBUILD_DERIVED_DATA=$(WARMBUILD_DERIVED_DATA_RAW:standardizepath)",
    ...(options.projects ? checkoutSettings(options.projects) : []),
    `SWIFT_OTHER_PREFIX_MAPPINGS=${maps}`,
    `CLANG_OTHER_PREFIX_MAPPINGS=${maps}`,
    "CLANG_MODULES_BUILD_SESSION_FILE=",
  ];
};
