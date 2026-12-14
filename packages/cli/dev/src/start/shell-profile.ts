import { homedir } from "node:os";
import { join } from "node:path";
import { Effect, FileSystem } from "effect";
import { home, loginShell, xcodeXcconfigFile } from "@warmbuild/core/environment-variables";
import { readTextIfPresent } from "@warmbuild/core/files";
import type { Notice } from "@warmbuild/core/terminal/output";

export type ProfileChoice = "add" | "ask" | "print";

type Ask = (question: string) => Effect.Effect<boolean>;

export type ProfileOutcome =
  | { readonly kind: "present"; readonly profile: string }
  | { readonly kind: "added"; readonly profile: string }
  | { readonly kind: "not-added"; readonly profile: string };

export const profileFor = (shell: string | undefined, homeDirectory: string) =>
  shell?.endsWith("/bash") ? join(homeDirectory, ".bash_profile") : join(homeDirectory, ".zshrc");

export const startupFilesFor = (shell: string | undefined, homeDirectory: string) => {
  const profile = profileFor(shell, homeDirectory);
  if (shell?.endsWith("/bash")) return [profile];
  return [join(homeDirectory, ".zshenv"), join(homeDirectory, ".zprofile"), profile];
};

export const xcconfigExport = (xcconfig: string) => `export XCODE_XCCONFIG_FILE="${xcconfig}"`;

// Any assignment counts, so a value the user chose stays theirs.
const XCCONFIG_ASSIGNMENT = /^\s*(export\s+)?XCODE_XCCONFIG_FILE=/m;

export const setsXcconfig = (profileText: string) => XCCONFIG_ASSIGNMENT.test(profileText);

const profileBlock = (xcconfig: string) =>
  `\n# Warmbuild: xcodebuild in new shells uses the cache\n${xcconfigExport(xcconfig)}\n`;

const tildePath = (path: string, homeDirectory: string) =>
  path.startsWith(`${homeDirectory}/`) ? `~${path.slice(homeDirectory.length)}` : path;

const currentProfile = Effect.gen(function* () {
  const homeVariable = yield* home;
  const homeDirectory = homeVariable ?? homedir();
  const shell = yield* loginShell;
  const profile = profileFor(shell, homeDirectory);
  return {
    profile,
    startupFiles: startupFilesFor(shell, homeDirectory),
    shown: (path: string) => tildePath(path, homeDirectory),
  };
});

const fileSetsXcconfig = (path: string) =>
  Effect.map(readTextIfPresent(path), (text) => setsXcconfig(text ?? ""));

const fileSettingXcconfig = (files: ReadonlyArray<string>) =>
  Effect.map(Effect.filter(files, fileSetsXcconfig), (setting) => setting[0]);

const appendBlock = Effect.fnUntraced(function* (profile: string, xcconfig: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const before = yield* readTextIfPresent(profile);
  yield* fileSystem.writeFileString(profile, (before ?? "") + profileBlock(xcconfig));
}, Effect.orDie);

const agreed = (choice: ProfileChoice, question: string, ask: Ask | undefined) => {
  if (choice === "add") return Effect.succeed(true);
  if (choice === "print" || !ask) return Effect.succeed(false);
  return ask(question);
};

export const ensureXcconfigInProfile = Effect.fn("ensureXcconfigInProfile")(function* (
  xcconfig: string,
  choice: ProfileChoice,
  ask?: Ask,
) {
  const { profile, startupFiles, shown } = yield* currentProfile;
  const setting = yield* fileSettingXcconfig(startupFiles);
  if (setting !== undefined) {
    return { kind: "present", profile: shown(setting) } satisfies ProfileOutcome;
  }
  const question =
    `Add ${xcconfigExport(xcconfig)} to ${shown(profile)}, so xcodebuild in new shells uses ` +
    "the cache?";
  const agreedToAdd = yield* agreed(choice, question, ask);
  if (!agreedToAdd) {
    return { kind: "not-added", profile: shown(profile) } satisfies ProfileOutcome;
  }
  yield* appendBlock(profile, xcconfig);
  return { kind: "added", profile: shown(profile) } satisfies ProfileOutcome;
});

export const profileNotices = Effect.fn("profileNotices")(function* (
  outcome: ProfileOutcome,
  xcconfig: string,
) {
  const shellXcconfig = yield* xcodeXcconfigFile;
  const inThisShell = shellXcconfig === xcconfig;
  const command = xcconfigExport(xcconfig);
  const thisShell: ReadonlyArray<Notice> = inThisShell
    ? []
    : [{ mark: "warn", text: "In this shell:", command }];
  if (outcome.kind === "added") {
    const text = `xcodebuild: new shells use the cache (added to ${outcome.profile}).`;
    return [{ mark: "ok", text } satisfies Notice, ...thisShell];
  }
  if (outcome.kind === "present") {
    if (inThisShell) return [];
    const text = `xcodebuild: new shells use the cache (${outcome.profile}).`;
    return [{ mark: "ok", text } satisfies Notice, ...thisShell];
  }
  const text = `xcodebuild in a shell: add this line to ${outcome.profile} (new shells pick it up):`;
  return [{ mark: "warn", text, command } satisfies Notice];
});
