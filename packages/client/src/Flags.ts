import { dirname, resolve } from "node:path";
import { Effect, FileSystem, Option } from "effect";
import { upFrom } from "./Worktrees.ts";

// Every machine maps its checkout to this one path, so cache keys do not depend on where the
// checkout is, and a symlink from here to the checkout keeps #filePath, #file and debug info
// pointing at real files (tests that read or write next to their sources need that).
export const SOURCE_ROOT = "/tmp/warmbuild/src";
// Build products are mapped the same way. These paths only appear in debug info and diagnostics,
// so they need no link.
export const DERIVED_ROOT = "/tmp/warmbuild/derived";

export type LinkResult =
  | { readonly linked: true }
  | { readonly linked: false; readonly reason: string };

// Only this user may enter or change the directory that holds the link.
const PRIVATE_DIRECTORY_MODE = 0o700;
// The permission bits that let the group or the others write into a directory.
const WRITABLE_BY_OTHERS = 0o022;

// The directory is in /tmp, where any account can create it first. Whoever owns it decides where
// the link points, so it must be this user's and closed to the others. Returns why it cannot be
// used, or undefined when it can.
const claimLinkDirectory = (directory: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* fileSystem.makeDirectory(directory, { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
    const info = yield* fileSystem.lstat(directory);
    if (info.type !== "Directory") return `${directory} is not a directory`;
    const userId = process.getuid?.();
    const ownerId = Option.getOrUndefined(info.uid);
    const ownedByAnother = userId !== undefined && ownerId !== undefined && ownerId !== userId;
    if (ownedByAnother) return `${directory} belongs to another user`;
    // Ours but open (made under a loose umask, or by an earlier version): close it.
    const open = (info.mode & WRITABLE_BY_OTHERS) !== 0;
    if (open) yield* fileSystem.chmod(directory, PRIVATE_DIRECTORY_MODE);
    return undefined;
  });

const swapLink = (target: string, root: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const refused = yield* claimLinkDirectory(dirname(root));
    if (refused !== undefined) return { linked: false, reason: refused } as const;
    const existing = yield* Effect.option(fileSystem.readLink(root));
    if (existing._tag === "Some" && existing.value === target) return { linked: true } as const;
    const isLink = existing._tag === "Some";
    const present = yield* fileSystem.exists(root);
    if (present && !isLink) {
      return { linked: false, reason: `${root} exists and is not a symlink` } as const;
    }
    // Swap atomically: a build that already resolved the old link is not left without one.
    const temporary = `${root}.${process.pid}.tmp`;
    yield* fileSystem.symlink(target, temporary);
    yield* fileSystem.rename(temporary, root);
    return { linked: true } as const;
  });

// Points SOURCE_ROOT at `workspace`: creates the link, or replaces a link left by an earlier
// build. A real file or directory there is never touched.
export const linkSourceRoot = Effect.fn("linkSourceRoot")(function* (
  workspace: string,
  root: string = SOURCE_ROOT,
) {
  return yield* swapLink(resolve(workspace), root).pipe(
    Effect.catch((error) => Effect.succeed<LinkResult>({ linked: false, reason: error.message })),
  );
});

// The settings that turn a project's position in its checkout into the checkout root, for a Mac
// with many worktrees: `projects` maps each linked project's PROJECT_NAME to its directory relative
// to the checkout root (SRCROOT for its targets). Every build then maps its own checkout to
// SOURCE_ROOT, whichever worktree it runs in, and only its own: Xcode maps paths back through the
// same list, so one build must never see another checkout mapped to the same root. A project that
// is not listed keeps its own paths.
export const UNMAPPED = "/dev/null/warmbuild-unmapped";
export const checkoutSettings = (projects: ReadonlyMap<string, string>) => [
  ...[...projects].map(([name, dir]) => `WARMBUILD_ROOT_${name}=$(SRCROOT)${upFrom(dir)}`),
  `WARMBUILD_CHECKOUT_RAW=$(WARMBUILD_ROOT_$(PROJECT_NAME):default=${UNMAPPED})`,
  "WARMBUILD_CHECKOUT=$(WARMBUILD_CHECKOUT_RAW:standardizepath)",
];

// The maps that cover no Swift source file: build products and Xcode's module cache.
const MAPS_WITHOUT_SOURCES = [
  `$(BUILT_PRODUCTS_DIR)=${DERIVED_ROOT}/products`,
  `$(MODULE_CACHE_DIR)=${DERIVED_ROOT}/root/ModuleCache.noindex`,
];

// XCODE_VERSION_MAJOR of the Xcodes whose Swift compiler (6.2 and 6.3) crashes when a map renames
// a source file: while it records a diagnostic for the cache it looks the batch's files up by their
// mapped names, finds only those that already had a diagnostic, and dies with bad_optional_access
// as soon as the batch's first file has one and another has none. The build then fails without
// the message. Fixed in the compiler of Xcode 27 (swiftlang/swift, lib/Frontend/
// CachedDiagnostics.cpp, addInputsToSourceMgr). With these Xcodes Swift gets only the maps that
// cover no source file, so its cache keys depend on where the checkout and DerivedData are: a
// build still hits from the same paths (a CI runner's), not from another worktree.
export const XCODES_THAT_CRASH_ON_MAPPED_SOURCES = ["2600"];

// Which of the two lists of maps this Xcode's Swift compiler gets.
const SWIFT_MAPS_KIND = "$(WARMBUILD_SWIFT_MAPS_FOR_XCODE_$(XCODE_VERSION_MAJOR):default=all)";

// The xcodebuild build settings that route Xcode's compilation cache through the server.
// `sourceRoot` is where the workspace is mapped (SOURCE_ROOT). Without it the workspace keeps its
// real path: builds still hit across runs in the same directory, not from another machine. With
// `projects` (a developer's Mac) each build maps its own checkout, found from SRCROOT
// (checkoutSettings), instead of `workspace`.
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
    ...MAPS_WITHOUT_SOURCES,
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
    `WARMBUILD_SWIFT_MAPS_all=${maps}`,
    `WARMBUILD_SWIFT_MAPS_withoutSources=${MAPS_WITHOUT_SOURCES.join(" ")}`,
    ...XCODES_THAT_CRASH_ON_MAPPED_SOURCES.map(
      (major) => `WARMBUILD_SWIFT_MAPS_FOR_XCODE_${major}=withoutSources`,
    ),
    `WARMBUILD_SWIFT_MAPS_KIND=${SWIFT_MAPS_KIND}`,
    "SWIFT_OTHER_PREFIX_MAPPINGS=$(WARMBUILD_SWIFT_MAPS_$(WARMBUILD_SWIFT_MAPS_KIND))",
    `CLANG_OTHER_PREFIX_MAPPINGS=${maps}`,
    "CLANG_MODULES_BUILD_SESSION_FILE=",
  ];
};

type BuildSettingsOptions = {
  readonly socket: string;
  readonly casPath: string;
  readonly workspace: string;
};

// The settings for one build that maps `workspace` to `root` (`flags --link` on CI, `run` on a
// Mac), and whether `root` now links to it. The map does not depend on the link: CI's keys hold
// `root`, so a build that maps anywhere else misses every compile of the project's own sources.
// The link only lets #filePath, the debugger and tests that read files beside their sources find
// them; when it fails (a sandbox that may not write to /tmp, another user's /tmp/warmbuild) the
// build still hits, and the caller says what the link points at instead.
export const linkedBuildSettings = Effect.fn("linkedBuildSettings")(function* (
  options: BuildSettingsOptions,
  root: string = SOURCE_ROOT,
) {
  const link = yield* linkSourceRoot(options.workspace, root);
  const settings = xcodebuildSettings({ ...options, sourceRoot: root });
  return { settings, link };
});

// What a build whose link failed is told: its keys still match CI's, its source paths do not.
export const unlinkedWarning = (reason: string, root: string = SOURCE_ROOT) =>
  `warmbuild: could not link ${root} to this checkout (${reason}). The cache still hits ` +
  `(keys map the checkout to ${root}), but #filePath, the debugger and tests that read files ` +
  `beside their sources look in ${root}, which is not this checkout.`;
