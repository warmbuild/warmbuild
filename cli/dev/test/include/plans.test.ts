import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { parse } from "yaml";
import { INCLUDE_LINE } from "../../src/include/line.ts";
import { includePlans, planDone } from "../../src/include/plans.ts";
import { applyPlans } from "../../src/include/writes.ts";
import { pbxproj, repo } from "./fixtures.ts";

describe("the project's include line", () => {
  it.effect("XcodeGen with configFiles: adds the line to each base xcconfig, once", () =>
    Effect.gen(function* () {
      const dir = repo({
        "ios/project.yml":
          "name: App\nconfigFiles:\n  Debug: Config/Debug.xcconfig\n  Release: Config/Release.xcconfig\n",
        "ios/Config/Debug.xcconfig": "SWIFT_VERSION = 6",
        "ios/Config/Release.xcconfig": "SWIFT_VERSION = 6\n",
      });
      const plans = yield* includePlans(dir);
      expect(plans).toEqual([
        {
          kind: "xcconfigs",
          project: "ios/project.yml",
          files: ["ios/Config/Debug.xcconfig", "ios/Config/Release.xcconfig"],
          missing: ["ios/Config/Debug.xcconfig", "ios/Config/Release.xcconfig"],
        },
      ]);
      expect(yield* applyPlans(dir, plans)).toEqual([
        "ios/Config/Debug.xcconfig",
        "ios/Config/Release.xcconfig",
      ]);
      const debug = readFileSync(join(dir, "ios/Config/Debug.xcconfig"), "utf8");
      expect(debug.startsWith("SWIFT_VERSION = 6\n")).toBe(true);
      expect(debug.trimEnd().endsWith(INCLUDE_LINE)).toBe(true);
      expect((yield* includePlans(dir)).every(planDone)).toBe(true);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "XcodeGen without configFiles: creates Warmbuild.xcconfig and names it for every configuration, keeping project.yml's text",
    () =>
      Effect.gen(function* () {
        const yml =
          "# the app\nname: App\nconfigs:\n  Debug: debug\n  Beta: release\n  Release: release\ntargets: {}\n";
        const dir = repo({ "project.yml": yml });
        const plans = yield* includePlans(dir);
        expect(plans).toEqual([
          {
            kind: "xcodegen-create",
            project: "project.yml",
            file: "Warmbuild.xcconfig",
            configs: ["Debug", "Beta", "Release"],
          },
        ]);
        yield* applyPlans(dir, plans);
        const after = readFileSync(join(dir, "project.yml"), "utf8");
        expect(after.startsWith(yml)).toBe(true);
        expect(parse(after).configFiles).toEqual({
          Debug: "Warmbuild.xcconfig",
          Beta: "Warmbuild.xcconfig",
          Release: "Warmbuild.xcconfig",
        });
        expect(readFileSync(join(dir, "Warmbuild.xcconfig"), "utf8")).toContain(INCLUDE_LINE);
        expect((yield* includePlans(dir)).every(planDone)).toBe(true);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("a plain .xcodeproj: its base xcconfig, or by hand when there is none", () =>
    Effect.gen(function* () {
      const based = repo({
        "App.xcodeproj/project.pbxproj": pbxproj(true),
        "Config/Base.xcconfig": "// base\n",
      });
      expect(yield* includePlans(based)).toEqual([
        {
          kind: "xcconfigs",
          project: "App.xcodeproj/project.pbxproj",
          files: ["Config/Base.xcconfig"],
          missing: ["Config/Base.xcconfig"],
        },
      ]);
      const plain = repo({ "App.xcodeproj/project.pbxproj": pbxproj(false) });
      expect(yield* includePlans(plain)).toMatchObject([
        { kind: "manual", project: "App.xcodeproj/project.pbxproj" },
      ]);
      const generated = repo({
        "App.xcodeproj/project.pbxproj": pbxproj(false),
        "project.yml": "name: App\n",
      });
      expect((yield* includePlans(generated)).map((p) => p.kind)).toEqual(["xcodegen-create"]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
