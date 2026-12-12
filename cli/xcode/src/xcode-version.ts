import { Effect, Path } from "effect";
import { developerDir } from "@warmbuild/core/environment-variables";
import { outputIfSucceeds } from "@warmbuild/core/run-command";

// Which Xcode a job ran, read from the selected Xcode's version.plist: starting xcodebuild for
// `-version` can take seconds on a busy runner.

// xcode-select and plutil only read a file; one that hangs must not hold up the job.
const PROBE_TIMEOUT = "10 seconds";

const probe = (command: string, args: ReadonlyArray<string>) =>
  outputIfSucceeds(command, args, { timeout: PROBE_TIMEOUT }).pipe(
    Effect.map((output) => output?.trim() || undefined),
  );

// DEVELOPER_DIR when set, else the directory xcode-select chose.
const selectedDeveloperDir = Effect.gen(function* () {
  const fromEnvironment = yield* developerDir;
  if (fromEnvironment) return fromEnvironment;
  return yield* probe("xcode-select", ["-p"]);
});

const plistValue = (plist: string, key: string) =>
  probe("plutil", ["-extract", key, "raw", "-o", "-", plist]);

// "Xcode 27.2 Build version 27B52", as `xcodebuild -version` prints it on one line.
export const xcodeFromPlist = Effect.fn("xcodeFromPlist")(function* () {
  const developer = yield* selectedDeveloperDir;
  if (!developer) return undefined;
  const paths = yield* Path.Path;
  const plist = paths.join(developer, "..", "version.plist");
  const version = yield* plistValue(plist, "CFBundleShortVersionString");
  const build = yield* plistValue(plist, "ProductBuildVersion");
  if (!version || !build) return undefined;
  return `Xcode ${version} Build version ${build}`;
});
