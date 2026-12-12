import type { Check } from "./doctor.ts";
import type { Surroundings } from "./surroundings.ts";
import type { SeenBuild } from "../builds/seen-builds.ts";
import { packagesNote } from "../include/swift-packages.ts";

const timeOf = (time: number) => new Date(time).toLocaleTimeString();

const newestFirst = (builds: ReadonlyArray<SeenBuild>) => [...builds].reverse();

const missedXcconfig = (build: SeenBuild) =>
  build.asked === false && build.xcconfigEnv === false && build.settingsInArgs !== true;

const lastBuildHere = (around: Surroundings) =>
  around.checkout
    ? newestFirst(around.recentSeen).find((build) => build.worktree === around.checkout)
    : undefined;

const unaskedBuildCheck = (around: Surroundings): Check | undefined => {
  const { checkout, projectIncludes, tilde } = around;
  const unasked = newestFirst(around.recentSeen).find(missedXcconfig);
  const unaskedExcused =
    unasked?.worktree !== undefined && unasked.worktree === checkout && projectIncludes;
  if (!unasked || unaskedExcused) return undefined;
  return {
    id: "xcconfig",
    ok: false,
    detail:
      `The xcodebuild in ${tilde(unasked.worktree ?? "?")} at ${timeOf(unasked.startedAt)} ` +
      "did not use the Warmbuild xcconfig (no XCODE_XCCONFIG_FILE in its environment, and " +
      "it asked the cache nothing).",
    fix: projectIncludes
      ? "Its project includes Warmbuild now; build again."
      : "warmbuild start --add-include   (in that repository; commit the line) — or run " +
        `xcodebuild with XCODE_XCCONFIG_FILE="${around.paths.xcconfig}"`,
  };
};

// `warmbuild run` passes the cache settings itself (and drops XCODE_XCCONFIG_FILE, which would
// outrank them), so a checkout built with it needs neither the variable nor the include.
const builtWithRunCheck = (around: Surroundings, lastHere: SeenBuild | undefined) => {
  if (!around.checkout || around.shellEnv || lastHere?.settingsInArgs !== true) return undefined;
  return {
    id: "xcconfig",
    ok: true,
    detail:
      `The last build here (${timeOf(lastHere.startedAt)}) ran through warmbuild run, which ` +
      "passes the cache settings itself.",
  } satisfies Check;
};

const noIncludeCheck = (around: Surroundings) => {
  if (!around.checkout || around.projectIncludes || around.shellEnv) return undefined;
  return {
    id: "xcconfig",
    ok: false,
    detail:
      "xcodebuild in this shell does not use Warmbuild: XCODE_XCCONFIG_FILE is not set here " +
      "and the project does not include it.",
    fix:
      'warmbuild start --add-include   (adds #include? "warmbuild.local.xcconfig" to the ' +
      `project; commit it) — or: export XCODE_XCCONFIG_FILE="${around.paths.xcconfig}"`,
  } satisfies Check;
};

const includedWithPackages = (around: Surroundings) =>
  around.checkout !== undefined && around.projectIncludes && around.packages.length > 0;

const packagesWithoutVariableCheck = (around: Surroundings) => {
  if (!includedWithPackages(around) || around.shellEnv) return undefined;
  const xcconfig = around.paths.xcconfig;
  return {
    id: "xcconfig",
    ok: false,
    detail:
      "The project includes the Warmbuild xcconfig, but only its own targets read it. " +
      `${packagesNote(around.packages, xcconfig)} XCODE_XCCONFIG_FILE is not set in this shell.`,
    fix:
      `export XCODE_XCCONFIG_FILE="${xcconfig}"   (in ~/.zshrc; the Xcode app gets it from ` +
      "launchd)",
  } satisfies Check;
};

const lastBuildMissedPackagesCheck = (around: Surroundings, lastHere: SeenBuild | undefined) => {
  const lastHereMissed = lastHere?.xcconfigEnv === false && lastHere.settingsInArgs !== true;
  if (!includedWithPackages(around) || !lastHereMissed) return undefined;
  return {
    id: "xcconfig",
    ok: false,
    detail:
      `The last xcodebuild here (${timeOf(lastHere.startedAt)}) ran without ` +
      "XCODE_XCCONFIG_FILE: the project's own targets used the cache, its Swift packages " +
      `(${around.packages.join(", ")}) did not.`,
    fix: `Build with XCODE_XCCONFIG_FILE="${around.paths.xcconfig}" (this shell has it now).`,
  } satisfies Check;
};

const overriddenCheck = (around: Surroundings) => {
  const { checkout, projectIncludes, shellEnv, harmful } = around;
  if (!checkout || !projectIncludes || shellEnv || !harmful.length) return undefined;
  const xcconfig = around.paths.xcconfig;
  const settings = harmful.map((override) => `${override.file} sets ${override.names.join(", ")}`);
  return {
    id: "xcconfig",
    ok: false,
    detail: `${settings.join("; ")} for the project or its targets, which wins over the include.`,
    fix: `Remove those settings, or export XCODE_XCCONFIG_FILE="${xcconfig}" (it wins over them)`,
  } satisfies Check;
};

const settledCheck = (around: Surroundings): Check => {
  if (around.shellEnv) {
    return {
      id: "xcconfig",
      ok: true,
      detail: "XCODE_XCCONFIG_FILE points at the Warmbuild xcconfig in this shell.",
    };
  }
  if (!around.checkout) {
    return {
      id: "xcconfig",
      ok: true,
      skipped: true,
      detail:
        "Not in a repository, so no project to check: run warmbuild doctor in your checkout to " +
        "see whether its builds use the Warmbuild xcconfig.",
    };
  }
  return {
    id: "xcconfig",
    ok: true,
    detail:
      "The project includes the Warmbuild xcconfig, and it has no Swift packages the include " +
      "would miss.",
  };
};

export const xcconfigCheck = (around: Surroundings): Check => {
  const lastHere = lastBuildHere(around);
  return (
    unaskedBuildCheck(around) ??
    builtWithRunCheck(around, lastHere) ??
    noIncludeCheck(around) ??
    packagesWithoutVariableCheck(around) ??
    lastBuildMissedPackagesCheck(around, lastHere) ??
    overriddenCheck(around) ??
    settledCheck(around)
  );
};
