import { dirname, resolve } from "node:path";
import { Effect, FileSystem, Option } from "effect";
import { upFrom } from "./worktrees.ts";

// Every machine maps its checkout here so cache keys do not depend on where it is; a symlink
// keeps #filePath and debug info pointing at real files.
export const SOURCE_ROOT = "/tmp/warmbuild/src";
export const DERIVED_ROOT = "/tmp/warmbuild/derived";

export type LinkResult =
  | { readonly linked: true }
  | { readonly linked: false; readonly reason: string };

const PRIVATE_DIRECTORY_MODE = 0o700;
const WRITABLE_BY_OTHERS = 0o022;

// /tmp lets any account create the directory first, and its owner decides where the link points.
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

export const linkSourceRoot = Effect.fn("linkSourceRoot")(function* (
  workspace: string,
  root: string = SOURCE_ROOT,
) {
  return yield* swapLink(resolve(workspace), root).pipe(
    Effect.catch((error) => Effect.succeed<LinkResult>({ linked: false, reason: error.message })),
  );
});

// Xcode maps paths back through the same list, so one build must never see another checkout
// mapped to the same root.
export const UNMAPPED = "/dev/null/warmbuild-unmapped";
export const checkoutSettings = (projects: ReadonlyMap<string, string>) => [
  ...[...projects].map(([name, dir]) => `WARMBUILD_ROOT_${name}=$(SRCROOT)${upFrom(dir)}`),
  `WARMBUILD_CHECKOUT_RAW=$(WARMBUILD_ROOT_$(PROJECT_NAME):default=${UNMAPPED})`,
  "WARMBUILD_CHECKOUT=$(WARMBUILD_CHECKOUT_RAW:standardizepath)",
];

const MAPS_WITHOUT_SOURCES = [
  `$(BUILT_PRODUCTS_DIR)=${DERIVED_ROOT}/products`,
  `$(MODULE_CACHE_DIR)=${DERIVED_ROOT}/root/ModuleCache.noindex`,
];

// Xcodes whose Swift compiler (6.2, 6.3) dies with bad_optional_access when a map renames a
// source file and it records a diagnostic for the cache, so the build fails without the message.
// Fixed in Xcode 27 (swiftlang/swift lib/Frontend/CachedDiagnostics.cpp). They get only the maps
// that cover no source file, so they hit from the same paths only, not from another worktree.
export const XCODES_THAT_CRASH_ON_MAPPED_SOURCES = ["2600"];

const SWIFT_MAPS_KIND = "$(WARMBUILD_SWIFT_MAPS_FOR_XCODE_$(XCODE_VERSION_MAJOR):default=all)";

// A build's OBJROOT is <DerivedData>/Build/Intermediates.noindex. Archive (whose tasks run as
// `install`) moves it to …/Intermediates.noindex/ArchiveIntermediates/<scheme>/
// IntermediateBuildFilesPath, three folders deeper; one level count for both left DerivedData's
// own folders (SourcePackages) unmapped in every archive key. OBJROOT gets a map of its own, so
// another project's intermediates (a package's module map) read the same in a build and an
// archive, and a Release build fills the archive's keys.
const UP_FROM_BUILD_OBJROOT = "/../..";
const UP_FROM_ARCHIVE_OBJROOT = "/../../../../..";
const ARCHIVE_ACTIONS = ["archive", "install"];
const UP_FROM_OBJROOT = `$(WARMBUILD_UP_FROM_OBJROOT_$(ACTION):default=${UP_FROM_BUILD_OBJROOT})`;

const derivedDataSettings = () => [
  ...ARCHIVE_ACTIONS.map(
    (action) => `WARMBUILD_UP_FROM_OBJROOT_${action}=${UP_FROM_ARCHIVE_OBJROOT}`,
  ),
  `WARMBUILD_DERIVED_DATA_RAW=$(OBJROOT)${UP_FROM_OBJROOT}`,
  "WARMBUILD_DERIVED_DATA=$(WARMBUILD_DERIVED_DATA_RAW:standardizepath)",
];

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
  // The compilers match prefixes as text, so the DerivedData path is standardized. Each target
  // appears once: Xcode maps paths back, and a second map to the same root sends them to the wrong
  // place.
  const maps = [
    `$(PROJECT_TEMP_DIR)=${DERIVED_ROOT}/temp`,
    ...MAPS_WITHOUT_SOURCES,
    `$(OBJROOT)=${DERIVED_ROOT}/objects`,
    `$(WARMBUILD_DERIVED_DATA)=${DERIVED_ROOT}/root`,
    ...(checkout && target ? [`${checkout}=${target}`] : []),
  ].join(" ");
  return [
    "COMPILATION_CACHE_ENABLE_CACHING=YES",
    `COMPILATION_CACHE_CAS_PATH=${options.casPath}`,
    "COMPILATION_CACHE_ENABLE_PLUGIN=YES",
    `COMPILATION_CACHE_REMOTE_SERVICE_PATH=${options.socket}`,
    "COMPILATION_CACHE_ENABLE_DETACHED_KEY_QUERIES=YES",
    "SWIFT_ENABLE_PREFIX_MAPPING=YES",
    "CLANG_ENABLE_PREFIX_MAPPING=YES",
    // Xcode's own project mapping rewrites the project directory to a path that does not exist,
    // which breaks #filePath; the explicit maps below cover what it would.
    "SWIFT_ENABLE_PROJECT_PREFIX_MAPPING=NO",
    "CLANG_ENABLE_PROJECT_PREFIX_MAPPING=NO",
    ...derivedDataSettings(),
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

// CI's keys hold `root`, so the map does not depend on whether the link succeeded.
export const linkedBuildSettings = Effect.fn("linkedBuildSettings")(function* (
  options: BuildSettingsOptions,
  root: string = SOURCE_ROOT,
) {
  const link = yield* linkSourceRoot(options.workspace, root);
  const settings = xcodebuildSettings({ ...options, sourceRoot: root });
  return { settings, link };
});

export const unlinkedWarning = (reason: string, root: string = SOURCE_ROOT) =>
  `warmbuild: could not link ${root} to this checkout (${reason}). The cache still hits ` +
  `(keys map the checkout to ${root}), but #filePath, the debugger and tests that read files ` +
  `beside their sources look in ${root}, which is not this checkout.`;
