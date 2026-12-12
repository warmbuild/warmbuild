import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer } from "effect";
import {
  ensureXcconfigInProfile,
  profileFor,
  profileNotices,
  setsXcconfig,
  startupFilesFor,
} from "../../src/start/shell-profile.ts";
import { noticesLines, plainStyle } from "@warmbuild/core/terminal/output";
import { shouldTell } from "../../src/xcode-restart.ts";

const XCCONFIG = "/Users/dev/.warmbuild/warmbuild.xcconfig";
const LINE = `export XCODE_XCCONFIG_FILE="${XCCONFIG}"`;

const inHome = (home: string, variables: Record<string, string> = {}) =>
  Effect.provide(
    Layer.mergeAll(
      NodeServices.layer,
      ConfigProvider.layer(
        ConfigProvider.fromEnvRecord({ HOME: home, SHELL: "/bin/zsh", ...variables }),
      ),
    ),
  );

const answering = (answer: boolean, questions: Array<string>) => (question: string) =>
  Effect.sync(() => {
    questions.push(question);
    return answer;
  });

describe("the shell profile line", () => {
  it("picks the login shell's profile, as install.sh does", () => {
    expect(profileFor("/bin/zsh", "/Users/dev")).toBe("/Users/dev/.zshrc");
    expect(profileFor("/opt/homebrew/bin/bash", "/Users/dev")).toBe("/Users/dev/.bash_profile");
    expect(profileFor(undefined, "/Users/dev")).toBe("/Users/dev/.zshrc");
  });

  it("counts any assignment of the variable, so a value the user set stays", () => {
    expect(setsXcconfig(`# mine\nexport XCODE_XCCONFIG_FILE="$HOME/other.xcconfig"\n`)).toBe(true);
    expect(setsXcconfig("XCODE_XCCONFIG_FILE=/x.xcconfig\n")).toBe(true);
    expect(setsXcconfig("# XCODE_XCCONFIG_FILE is set by Warmbuild\n")).toBe(false);
  });

  it.effect("asks before adding the line, and adds it once", () => {
    const home = mkdtempSync(join(tmpdir(), "wb-profile-"));
    return Effect.gen(function* () {
      const questions: Array<string> = [];
      const added = yield* ensureXcconfigInProfile(XCCONFIG, "ask", answering(true, questions));
      expect(added).toEqual({ kind: "added", profile: "~/.zshrc" });
      expect(questions).toEqual([
        `Add ${LINE} to ~/.zshrc, so xcodebuild in new shells uses the cache?`,
      ]);
      expect(readFileSync(join(home, ".zshrc"), "utf8")).toContain(`\n${LINE}\n`);
      const again = yield* ensureXcconfigInProfile(XCCONFIG, "ask", answering(true, questions));
      expect(again.kind).toBe("present");
      expect(questions).toHaveLength(1);
      expect(
        readFileSync(join(home, ".zshrc"), "utf8").match(/XCODE_XCCONFIG_FILE=/g),
      ).toHaveLength(1);
    }).pipe(inHome(home));
  });

  it("reads zsh's ~/.zshenv and ~/.zprofile too, and only the profile for bash", () => {
    expect(startupFilesFor("/bin/zsh", "/Users/dev")).toEqual([
      "/Users/dev/.zshenv",
      "/Users/dev/.zprofile",
      "/Users/dev/.zshrc",
    ]);
    expect(startupFilesFor("/bin/bash", "/Users/dev")).toEqual(["/Users/dev/.bash_profile"]);
  });

  it("counts an indented assignment inside an if block", () => {
    const block =
      'if [ -d "$HOME/.warmbuild" ]; then\n' +
      '  export XCODE_XCCONFIG_FILE="$HOME/.warmbuild/warmbuild.xcconfig"\nfi\n';
    expect(setsXcconfig(block)).toBe(true);
  });

  it.effect.each([".zshenv", ".zprofile"])(
    "neither asks nor adds a line when %s already sets the variable",
    (file) => {
      const home = mkdtempSync(join(tmpdir(), "wb-profile-"));
      const block =
        'if [ -d "$HOME/.warmbuild" ]; then\n' +
        '  export XCODE_XCCONFIG_FILE="$HOME/.warmbuild/warmbuild.xcconfig"\nfi\n';
      writeFileSync(join(home, file), block);
      return Effect.gen(function* () {
        const questions: Array<string> = [];
        const outcome = yield* ensureXcconfigInProfile(XCCONFIG, "add", answering(true, questions));
        expect(outcome).toEqual({ kind: "present", profile: `~/${file}` });
        const asked = yield* ensureXcconfigInProfile(XCCONFIG, "ask", answering(true, questions));
        expect(asked.kind).toBe("present");
        expect(questions).toEqual([]);
        expect(existsSync(join(home, ".zshrc"))).toBe(false);
      }).pipe(inHome(home));
    },
  );

  it.effect("edits nothing when declined, when only printing, or without a terminal", () =>
    Effect.gen(function* () {
      const questions: Array<string> = [];
      const declined = yield* ensureXcconfigInProfile(XCCONFIG, "ask", answering(false, questions));
      expect(declined.kind).toBe("not-added");
      expect((yield* ensureXcconfigInProfile(XCCONFIG, "print")).kind).toBe("not-added");
      expect((yield* ensureXcconfigInProfile(XCCONFIG, "ask")).kind).toBe("not-added");
      expect(questions).toHaveLength(1);
      expect(noticesLines(plainStyle, yield* profileNotices(declined, XCCONFIG))).toEqual([
        "  ! xcodebuild in a shell: add this line to ~/.zshrc (new shells pick it up):",
        `      ${LINE}`,
      ]);
    }).pipe(inHome(mkdtempSync(join(tmpdir(), "wb-profile-")))),
  );

  it.effect("adds without asking with --add-to-profile, to ~/.bash_profile for bash", () =>
    Effect.gen(function* () {
      const home = mkdtempSync(join(tmpdir(), "wb-profile-"));
      writeFileSync(join(home, ".bash_profile"), "export PATH=/x:$PATH\n");
      const added = yield* ensureXcconfigInProfile(XCCONFIG, "add").pipe(
        inHome(home, { SHELL: "/bin/bash" }),
      );
      expect(added.profile).toBe("~/.bash_profile");
      expect(readFileSync(join(home, ".bash_profile"), "utf8")).toMatch(
        /^export PATH=\/x:\$PATH\n\n# Warmbuild: .*\nexport XCODE_XCCONFIG_FILE=/,
      );
      expect(existsSync(join(home, ".zshrc"))).toBe(false);
      const notices = yield* profileNotices(added, XCCONFIG).pipe(inHome(home));
      expect(noticesLines(plainStyle, notices)).toEqual([
        "  ✓ xcodebuild: new shells use the cache (added to ~/.bash_profile).",
        "  ! In this shell:",
        `      ${LINE}`,
      ]);
    }),
  );

  it.effect("says nothing about a shell that already has the variable", () =>
    Effect.gen(function* () {
      const home = mkdtempSync(join(tmpdir(), "wb-profile-"));
      const lines = yield* profileNotices({ kind: "present", profile: "~/.zshrc" }, XCCONFIG).pipe(
        inHome(home, { XCODE_XCCONFIG_FILE: XCCONFIG }),
      );
      expect(lines).toEqual([]);
    }),
  );
});

describe("restarting Xcode", () => {
  it("is named only for an open Xcode without the variable, once per Xcode", () => {
    expect(shouldTell(undefined, undefined, undefined)).toBe(false);
    expect(shouldTell(501, true, undefined)).toBe(false);
    expect(shouldTell(501, false, undefined)).toBe(true);
    expect(shouldTell(501, undefined, undefined)).toBe(true);
    expect(shouldTell(501, false, 501)).toBe(false);
    expect(shouldTell(502, false, 501)).toBe(true);
  });
});
