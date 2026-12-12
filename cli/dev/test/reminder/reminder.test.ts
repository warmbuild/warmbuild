import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Console, Effect } from "effect";
import { devPaths } from "../../src/dev.ts";
import { localText } from "../../src/include/local-includes.ts";
import { applyReminders, reminderPlans } from "../../src/reminder/reminder.ts";
import { reminderScript } from "../../src/reminder/step.ts";
import { devInit, teamMessage } from "../../src/team-commands.ts";
import { fixtureYml, repo, WEB } from "./fixtures.ts";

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

const capturing = (lines: Array<string>) =>
  Effect.provideService(Console.Console, {
    ...globalThis.console,
    log: (...args: ReadonlyArray<unknown>) => lines.push(args.join(" ")),
  });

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
        expect(text).toContain(`name = App;`);
        expect(text).toMatch(
          new RegExp(
            `BBBBBBBBBBBBBBBBBBBBBBB2 /\\* App \\*/ = \\{\\n\\t\\t\\tisa = PBXNativeTarget;\\n\\t\\t\\tbuildPhases = \\(\\n\\t\\t\\t\\t${id} /\\* Warmbuild \\*/,\\n\\t\\t\\t\\tBBBBBBBBBBBBBBBBBBBBBBB4`,
          ),
        );
        expect(text.match(new RegExp(id!, "g"))).toHaveLength(2);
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
