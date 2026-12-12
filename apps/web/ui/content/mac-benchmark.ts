export interface MacTaskWork {
  readonly kind: string;
  readonly withoutS: number;
  readonly cachedS: number;
  readonly approximate?: boolean;
}

export const MAC_SWIFT_COMPILE: MacTaskWork = { kind: "SwiftCompile", withoutS: 251, cachedS: 16 };

export const MAC_BUILD = {
  app: "a 58-module iOS app",
  date: "30 November 2026",
  client: "1.14.2",
  xcode: "Xcode 27.2",
  build: "`xcodebuild build-for-testing`, clean DerivedData each time",
  workSource: "every task in `-showBuildTimingSummary`, summed across cores",
  withoutWallS: 79,
  cachedWallS: 73,
  withoutWorkS: 401,
  cachedWorkS: 164,
  tasksFromCache: 1393,
  tasksTotal: 1394,
  tasks: [
    MAC_SWIFT_COMPILE,
    { kind: "SwiftDriver", withoutS: 65, cachedS: 93 },
    { kind: "SwiftEmitModule", withoutS: 31, cachedS: 1 },
    { kind: "ExtractAppIntentsMetadata", withoutS: 15, cachedS: 17 },
    { kind: "Ld (linking)", withoutS: 11, cachedS: 14 },
    { kind: "Resources", withoutS: 28, cachedS: 23, approximate: true },
  ] satisfies ReadonlyArray<MacTaskWork>,
};

export const macWorkRatio = () => `${(MAC_BUILD.withoutWorkS / MAC_BUILD.cachedWorkS).toFixed(1)}×`;

export const macTasksText = () =>
  `${MAC_BUILD.tasksFromCache.toLocaleString("en-US")} of ` +
  `${MAC_BUILD.tasksTotal.toLocaleString("en-US")}`;

export const macBuildText = () =>
  `On a Mac (${MAC_BUILD.app}, ${MAC_BUILD.xcode}, client ${MAC_BUILD.client}, ` +
  `${MAC_BUILD.date}; ${MAC_BUILD.build}): about half the CPU work per build, ` +
  `${macWorkRatio()} less (${MAC_BUILD.withoutWorkS} s without Warmbuild, ` +
  `${MAC_BUILD.cachedWorkS} s reading the cache CI filled; ${MAC_BUILD.workSource}); ` +
  `${macTasksText()} compile tasks came from the cache, and Swift compiling fell from ` +
  `${MAC_SWIFT_COMPILE.withoutS} s to ${MAC_SWIFT_COMPILE.cachedS} s. Wall time was ` +
  `${MAC_BUILD.withoutWallS} s and ${MAC_BUILD.cachedWallS} s: one build on a fast Mac is not ` +
  `much faster; the gain shows when several agents, worktrees or builds run at once.`;
