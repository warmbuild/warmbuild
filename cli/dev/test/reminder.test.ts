import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Console, Effect } from "effect";
import { parse } from "yaml";
import { devPaths } from "../src/dev.ts";
import { localText } from "../src/project-include.ts";
import { applyReminders, reminderPlans, reminderScript } from "../src/reminder.ts";
import { devInit, teamMessage } from "../src/team-commands.ts";

const WEB = "https://warmbuild.test";
const git = (cwd: string, ...args: Array<string>) =>
  execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...args],
    { cwd, encoding: "utf8" },
  );
const repo = (files: Record<string, string>) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "wb-reminder-")));
  git(dir, "init", "-q");
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  return dir;
};

const fixtureYml = readFileSync(
  new URL("../../../fixtures/ios/project.yml", import.meta.url),
  "utf8",
);

const pbxproj = `// !$*UTF8*$!
{
	archiveVersion = 1;
	objects = {

/* Begin PBXNativeTarget section */
		BBBBBBBBBBBBBBBBBBBBBBB1 /* AppTests */ = {
			isa = PBXNativeTarget;
			buildPhases = (
				BBBBBBBBBBBBBBBBBBBBBBB3 /* Sources */,
			);
			name = AppTests;
			productType = "com.apple.product-type.bundle.unit-test";
		};
		BBBBBBBBBBBBBBBBBBBBBBB2 /* App */ = {
			isa = PBXNativeTarget;
			buildPhases = (
				BBBBBBBBBBBBBBBBBBBBBBB4 /* Sources */,
			);
			name = App;
			productType = "com.apple.product-type.application";
		};
/* End PBXNativeTarget section */

/* Begin PBXSourcesBuildPhase section */
		BBBBBBBBBBBBBBBBBBBBBBB3 /* Sources */ = {
			isa = PBXSourcesBuildPhase;
			files = (
			);
		};
		BBBBBBBBBBBBBBBBBBBBBBB4 /* Sources */ = {
			isa = PBXSourcesBuildPhase;
			files = (
			);
		};
/* End PBXSourcesBuildPhase section */
	};
}
`;

// Console output of an effect, line by line.
const capturing = (lines: Array<string>) =>
  Effect.provideService(Console.Console, {
    ...globalThis.console,
    log: (...args: ReadonlyArray<unknown>) => lines.push(args.join(" ")),
  });

// What Xcode does with a script phase: runs it with the build settings in the environment.
const run = (env: Record<string, string>) => {
  const started = performance.now();
  const r = spawnSync("/bin/sh", ["-c", reminderScript(WEB)], {
    env: { PATH: "/usr/bin:/bin", ...env },
    encoding: "utf8",
  });
  return { status: r.status, out: r.stdout + r.stderr, ms: performance.now() - started };
};

describe("the build step for Macs without Warmbuild", () => {
  it("prints one Xcode warning without Warmbuild, nothing with it or on CI, and never fails", () => {
    const missing = run({});
    expect(missing.status).toBe(0);
    expect(missing.out).toBe(
      `warning: Builds can reuse CI's compiled code: curl -fsSL ${WEB}/install.sh | sh\n`,
    );
    expect(missing.ms).toBeLessThan(50);
    expect(run({ WARMBUILD_INSTALLED: "YES" })).toMatchObject({ status: 0, out: "" });
    expect(run({ CI: "true" })).toMatchObject({ status: 0, out: "" });
  });

  it("is silent wherever Warmbuild is installed: the per-Mac include sets the setting", () => {
    expect(localText("/Users/me/.warmbuild/warmbuild.xcconfig")).toContain(
      "WARMBUILD_INSTALLED = YES",
    );
  });

  it.effect(
    "XcodeGen: adds one preBuildScripts step to the app target, once, keeping the rest",
    () =>
      Effect.gen(function* () {
        const dir = repo({ "ios/project.yml": `# The fixture app.\n${fixtureYml}` });
        expect(yield* reminderPlans(dir)).toEqual([
          { kind: "add", project: "ios/project.yml", target: "Fixture" },
        ]);
        expect(yield* applyReminders(dir, yield* reminderPlans(dir), WEB)).toEqual([
          "ios/project.yml",
        ]);
        const text = readFileSync(join(dir, "ios/project.yml"), "utf8");
        // Only lines added: everything else keeps its formatting.
        const added = text
          .split("\n")
          .filter((l) => !`# The fixture app.\n${fixtureYml}`.split("\n").includes(l));
        expect(
          text
            .split("\n")
            .filter((l) => !added.includes(l))
            .join("\n"),
        ).toBe(`# The fixture app.\n${fixtureYml}`);
        expect(added[0]).toBe("    preBuildScripts:");
        const spec = parse(text);
        expect(spec.targets.Fixture.preBuildScripts).toEqual([
          {
            name: "Warmbuild",
            script: reminderScript(WEB),
            basedOnDependencyAnalysis: false,
            showEnvVars: false,
          },
        ]);
        expect(spec.targets.FixtureTests.preBuildScripts).toBeUndefined();
        const { preBuildScripts: _, ...rest } = spec.targets.Fixture;
        expect({ ...spec, targets: { ...spec.targets, Fixture: rest } }).toEqual(parse(fixtureYml));
        expect(yield* reminderPlans(dir)).toEqual([
          { kind: "done", project: "ios/project.yml", target: "Fixture" },
        ]);
        expect(yield* applyReminders(dir, yield* reminderPlans(dir), WEB)).toEqual([]);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "XcodeGen: appends to the target's own preBuildScripts and leaves flow lists as they are",
    () =>
      Effect.gen(function* () {
        const yml = [
          "name: App",
          "targets:",
          "  App:",
          "    type: application",
          "    sources:",
          "      [",
          "        App,",
          "        Shared,",
          "      ]",
          "    preBuildScripts:",
          "      - name: Lint",
          "        script: swiftlint",
          "  # The widget.",
          "  Widget:",
          "    type: app-extension",
          "",
        ].join("\n");
        const dir = repo({ "project.yml": yml });
        expect(yield* applyReminders(dir, yield* reminderPlans(dir), WEB)).toEqual(["project.yml"]);
        const text = readFileSync(join(dir, "project.yml"), "utf8");
        expect(text).toContain("      [\n        App,\n        Shared,\n      ]\n");
        expect(text).toContain(
          "        script: swiftlint\n      - name: Warmbuild\n        script: |\n          # Warmbuild",
        );
        expect(text).toContain("        showEnvVars: false\n  # The widget.\n");
        expect(
          parse(text).targets.App.preBuildScripts.map((s: { name: string }) => s.name),
        ).toEqual(["Lint", "Warmbuild"]);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "a plain project: adds a script phase that always runs (no 'every build' warning) first in the app target",
    () =>
      Effect.gen(function* () {
        const dir = repo({ "App.xcodeproj/project.pbxproj": pbxproj });
        expect(yield* reminderPlans(dir)).toEqual([
          { kind: "add", project: "App.xcodeproj/project.pbxproj", target: "App" },
        ]);
        yield* applyReminders(dir, yield* reminderPlans(dir), WEB);
        const text = readFileSync(join(dir, "App.xcodeproj/project.pbxproj"), "utf8");
        const id = /\n\t\t([0-9A-F]{24}) \/\* Warmbuild \*\/ = \{/.exec(text)?.[1];
        expect(id).toBeDefined();
        expect(text).toContain("isa = PBXShellScriptBuildPhase;");
        expect(text).toContain("alwaysOutOfDate = 1;");
        expect(text).toMatch(
          /\/\* Begin PBXShellScriptBuildPhase section \*\/\n[\s\S]*\/\* End PBXShellScriptBuildPhase section \*\/\n\n\/\* Begin PBXSourcesBuildPhase section \*\//,
        );
        // The app target runs it first; the test target is untouched.
        expect(text).toContain(`name = App;`);
        expect(text).toMatch(
          new RegExp(
            `BBBBBBBBBBBBBBBBBBBBBBB2 /\\* App \\*/ = \\{\\n\\t\\t\\tisa = PBXNativeTarget;\\n\\t\\t\\tbuildPhases = \\(\\n\\t\\t\\t\\t${id} /\\* Warmbuild \\*/,\\n\\t\\t\\t\\tBBBBBBBBBBBBBBBBBBBBBBB4`,
          ),
        );
        expect(text.match(new RegExp(id!, "g"))).toHaveLength(2);
        // The script survives the plist string escaping.
        const script = /shellScript = ("(?:[^"\\]|\\.)*");/.exec(text)![1]!;
        expect(JSON.parse(script)).toBe(reminderScript(WEB));
        expect((yield* reminderPlans(dir))[0]!.kind).toBe("done");
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("warmbuild init adds the include and the step and says what to commit", () =>
    Effect.gen(function* () {
      const dir = repo({ "ios/project.yml": fixtureYml });
      const home = mkdtempSync(join(tmpdir(), "wb-home-"));
      const lines: Array<string> = [];
      expect(
        yield* devInit({ dir: join(dir, "ios"), paths: devPaths(home), web: WEB }).pipe(
          capturing(lines),
        ),
      ).toBe(0);
      const out = lines.join("\n");
      expect(out).toContain(
        'Added #include? "warmbuild.local.xcconfig" to ios/Warmbuild.xcconfig, ios/project.yml',
      );
      expect(out).toContain('Added the "Warmbuild" build step to Fixture (ios/project.yml)');
      expect(out).toContain("git add ios/Warmbuild.xcconfig ios/project.yml && git commit");
      const again: Array<string> = [];
      yield* devInit({ dir, paths: devPaths(home), web: WEB }).pipe(capturing(again));
      expect(again).toEqual(["The project is set up already; nothing changed."]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it("warmbuild invite: the install line and what it does", () => {
    const m = teamMessage(WEB);
    expect(m).toContain(`curl -fsSL ${WEB}/install.sh | sh`);
    expect(m).toContain("brew install warmbuild/tap/warmbuild");
    expect(m).toContain("invite link");
  });
});
