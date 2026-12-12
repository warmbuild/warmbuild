import { homedir } from "node:os";
import { join } from "node:path";
import { Effect, FileSystem } from "effect";
import { home, loginShell, xcodeXcconfigFile } from "@warmbuild/core/environment-variables";
import { readTextIfPresent } from "@warmbuild/core/files";
import type { Notice } from "@warmbuild/core/terminal-output";

// XCODE_XCCONFIG_FILE for xcodebuild in new shells. Apps (Xcode) get it from launchd, where the
// daemon sets it with `launchctl setenv`; a shell gets its environment from the terminal app, which
// started before that, so a shell needs one line in its profile. `start` adds that line only when
// the user agrees (or passed --add-to-profile), never silently.

// add: without asking (--add-to-profile); ask: in a terminal; print: show the line, edit nothing.
export type ProfileChoice = "add" | "ask" | "print";

type Ask = (question: string) => Effect.Effect<boolean>;

export type ProfileOutcome =
  | { readonly kind: "present"; readonly profile: string }
  | { readonly kind: "added"; readonly profile: string }
  | { readonly kind: "not-added"; readonly profile: string };

// The profile of the login shell, as install.sh picks it for PATH.
export const profileFor = (shell: string | undefined, homeDirectory: string) =>
  shell?.endsWith("/bash") ? join(homeDirectory, ".bash_profile") : join(homeDirectory, ".zshrc");

// Every file the login shell reads at start that may already set the variable, the profile that
// `start` writes to last. zsh reads ~/.zshenv and ~/.zprofile before ~/.zshrc.
export const startupFilesFor = (shell: string | undefined, homeDirectory: string) => {
  const profile = profileFor(shell, homeDirectory);
  if (shell?.endsWith("/bash")) return [profile];
  return [join(homeDirectory, ".zshenv"), join(homeDirectory, ".zprofile"), profile];
};

export const xcconfigExport = (xcconfig: string) => `export XCODE_XCCONFIG_FILE="${xcconfig}"`;

// Any assignment counts, so a value the user chose stays theirs: indented (inside an `if`), with
// or without `export`, and with any value ("$HOME/.warmbuild/…" as well as the absolute path).
const XCCONFIG_ASSIGNMENT = /^\s*(export\s+)?XCODE_XCCONFIG_FILE=/m;

export const setsXcconfig = (profileText: string) => XCCONFIG_ASSIGNMENT.test(profileText);

const profileBlock = (xcconfig: string) =>
  `\n# Warmbuild: xcodebuild in new shells uses the cache\n${xcconfigExport(xcconfig)}\n`;

const tildePath = (path: string, homeDirectory: string) =>
  path.startsWith(`${homeDirectory}/`) ? `~${path.slice(homeDirectory.length)}` : path;

const currentProfile = Effect.gen(function* () {
  const homeDirectory = (yield* home) ?? homedir();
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

// The first of the shell's start-up files that sets XCODE_XCCONFIG_FILE.
const fileSettingXcconfig = (files: ReadonlyArray<string>) =>
  Effect.map(Effect.filter(files, fileSetsXcconfig), (setting) => setting[0]);

const appendBlock = (profile: string, xcconfig: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const before = (yield* readTextIfPresent(profile)) ?? "";
    yield* fileSystem.writeFileString(profile, before + profileBlock(xcconfig));
  }).pipe(Effect.orDie);

const agreed = (choice: ProfileChoice, question: string, ask: Ask | undefined) => {
  if (choice === "add") return Effect.succeed(true);
  if (choice === "print" || !ask) return Effect.succeed(false);
  return ask(question);
};

// Adds the export line to the login shell's profile when none of its start-up files sets
// XCODE_XCCONFIG_FILE yet and the choice allows it.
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
  if (!(yield* agreed(choice, question, ask))) {
    return { kind: "not-added", profile: shown(profile) } satisfies ProfileOutcome;
  }
  yield* appendBlock(profile, xcconfig);
  return { kind: "added", profile: shown(profile) } satisfies ProfileOutcome;
});

// What `start` says about shells: nothing when this shell already has the variable.
export const profileNotices = Effect.fn("profileNotices")(function* (
  outcome: ProfileOutcome,
  xcconfig: string,
) {
  const inThisShell = (yield* xcodeXcconfigFile) === xcconfig;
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
  const text =
    `xcodebuild in a shell: add this line to ${outcome.profile} (new shells pick it up):`;
  return [{ mark: "warn", text, command } satisfies Notice];
});
