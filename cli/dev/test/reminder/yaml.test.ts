import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { parse } from "yaml";
import { applyReminders, reminderPlans } from "../../src/reminder/reminder.ts";
import { reminderScript } from "../../src/reminder/step.ts";
import { fixtureYml, repo, WEB } from "./fixtures.ts";

describe("the build step for Macs without Warmbuild", () => {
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
});
