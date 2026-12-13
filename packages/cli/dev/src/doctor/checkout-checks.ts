import { Effect } from "effect";
import { outputIfSucceeds } from "@warmbuild/core/process/run-command";
import { projectsOf } from "@warmbuild/xcode/worktrees";
import type { Check, DoctorInput } from "./doctor.ts";
import type { Surroundings } from "./surroundings.ts";
import type { Linked } from "../linked/worktrees.ts";

const DEFAULTS_TIMEOUT = "5 seconds";

const under = (path: string, dir: string) => path === dir || path.startsWith(`${dir}/`);

const TEMPORARY_FOLDERS = /^\/(private\/)?var\/folders\//;

export const inTmp = (path: string) =>
  under(path, "/tmp") || under(path, "/private/tmp") || TEMPORARY_FOLDERS.test(path);

const xcodeDerivedDataSetting = Effect.map(
  outputIfSucceeds("defaults", ["read", "com.apple.dt.Xcode", "IDECustomDerivedDataLocation"], {
    timeout: DEFAULTS_TIMEOUT,
  }),
  (output) => output?.trim() || undefined,
);

const unmappedReason = (unmapped: ReadonlyArray<string>, linked: Linked) =>
  unmapped.some((name) => linked.conflicts.includes(name))
    ? "the linked worktrees disagree on where the project is"
    : "not where the linked worktrees have it";

const notLinkedCheck = (checkout: string, tilde: (path: string) => string): Check => ({
  id: "linked",
  ok: false,
  detail: `${tilde(checkout)} is not linked, so its paths are not mapped like CI's.`,
  fix: `cd ${tilde(checkout)} && warmbuild start`,
});

const unmappedCheck = (unmapped: ReadonlyArray<string>, linked: Linked): Check => {
  const verb = unmapped.length === 1 ? "is" : "are";
  return {
    id: "mapped",
    ok: false,
    detail:
      `${unmapped.join(", ")} ${verb} not mapped to /tmp/warmbuild/src here ` +
      `(${unmappedReason(unmapped, linked)}): their keys hold this checkout's path, and ` +
      "nothing from CI hits.",
    fix:
      "warmbuild status lists the projects; check out the default branch in the other " +
      "worktrees, or warmbuild start in this one",
  };
};

export const linkedChecks = (around: Surroundings) =>
  Effect.gen(function* () {
    const { checkout, linked, tilde } = around;
    if (!checkout) return [];
    if (!linked.worktrees.includes(checkout)) return [notLinkedCheck(checkout, tilde)];
    const mine = yield* projectsOf(checkout);
    const unmapped = [...mine]
      .filter(([name, dir]) => linked.projects.get(name) !== dir)
      .map(([name]) => name);
    if (unmapped.length) return [unmappedCheck(unmapped, linked)];
    if (mine.size === 0) return [];
    const names = [...mine.keys()].join(", ");
    const check: Check = {
      id: "mapped",
      ok: true,
      detail: `Every project here maps to /tmp/warmbuild/src (${names}).`,
    };
    return [check];
  });

const tmpWorktreesCheck = (tmpWorktrees: ReadonlyArray<string>, around: Surroundings): Check => {
  const count =
    tmpWorktrees.length === 1
      ? "1 linked worktree is"
      : `${tmpWorktrees.length} linked worktrees are`;
  return {
    id: "derived-data",
    ok: false,
    detail:
      `${count} under /tmp (${around.tilde(tmpWorktrees[0]!)}): Swift compilations there ` +
      "miss.",
    fix: "Make worktrees in your home directory (git worktree add ~/src/<name> …).",
  };
};

export const derivedDataCheck = (input: DoctorInput, around: Surroundings) =>
  Effect.gen(function* () {
    const tmpBuilds = around.recentSeen.filter(
      (build) => build.derivedData !== undefined && inTmp(build.derivedData),
    );
    const custom = yield* input.xcodeDerivedData ?? xcodeDerivedDataSetting;
    const tmpWorktrees = around.linked.worktrees.filter(inTmp);
    const lastTmpBuild = tmpBuilds.at(-1);
    if (lastTmpBuild) {
      return {
        id: "derived-data",
        ok: false,
        detail:
          `xcodebuild ran with -derivedDataPath ${lastTmpBuild.derivedData} (under /tmp): ` +
          "compilations that use the project's C modules, and the Swift code importing them, " +
          "never hit there.",
        fix:
          "Drop -derivedDataPath (Xcode's default works) or use a folder in your home " +
          "directory, e.g. -derivedDataPath ~/Library/Developer/Xcode/DerivedData/<name>",
      } satisfies Check;
    }
    if (custom && inTmp(custom)) {
      return {
        id: "derived-data",
        ok: false,
        detail: `Xcode keeps DerivedData in ${custom} (under /tmp).`,
        fix: "Xcode > Settings > Locations > Derived Data: Default",
      } satisfies Check;
    }
    if (tmpWorktrees.length) return tmpWorktreesCheck(tmpWorktrees, around);
    return {
      id: "derived-data",
      ok: true,
      detail: "No DerivedData or worktree under /tmp.",
    } satisfies Check;
  });
