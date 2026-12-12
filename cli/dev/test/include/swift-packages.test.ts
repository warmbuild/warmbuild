import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { cacheOverrides, harmfulOverrides } from "../../src/include/cache-overrides.ts";
import { ensureProjectInclude } from "../../src/include/project-include.ts";
import { packageDependencies, packagesIn } from "../../src/include/swift-packages.ts";
import { repo } from "./fixtures.ts";

describe("the project's include line", () => {
  it.effect(
    "names the Swift packages it cannot reach and the project settings that win over it",
    () =>
      Effect.gen(function* () {
        const dir = repo({
          "apps/ios/project.yml":
            "name: Billet\nsettings:\n  configs:\n    Debug:\n      COMPILATION_CACHE_ENABLE_CACHING: $(BILLET_COMPILATION_CACHE:default=YES)\n      COMPILATION_CACHE_CAS_PATH: $(HOME)/Library/Caches/billet\npackages:\n  BilletCore:\n    path: ../../packages/ios/core\n  Remote:\n    url: https://github.com/acme/remote\n",
          "packages/ios/core/Package.swift":
            '// swift-tools-version: 6.0\nimport PackageDescription\nlet package = Package(\n  name: "BilletCore",\n  products: [.library(name: "Persistence", targets: ["Persistence"])]\n)\n',
          "Plain/App.xcodeproj/project.pbxproj": `{\n\t\tBBBBBBBBBBBBBBBBBBBBBBB1 = {\n\t\t\tisa = XCRemoteSwiftPackageReference;\n\t\t\trepositoryURL = "https://github.com/acme/thing.git";\n\t\t};\n\t\tBBBBBBBBBBBBBBBBBBBBBBB2 = {\n\t\t\tisa = XCLocalSwiftPackageReference;\n\t\t\trelativePath = ../Local;\n\t\t};\n\t\t\t\tSWIFT_OTHER_PREFIX_MAPPINGS = "/a=/b";\n}\n`,
        });
        expect(yield* packageDependencies(dir)).toEqual(["BilletCore", "Local", "Remote", "thing"]);
        const overrides = yield* cacheOverrides(dir);
        expect(overrides).toEqual([
          { file: "Plain/App.xcodeproj/project.pbxproj", names: ["SWIFT_OTHER_PREFIX_MAPPINGS"] },
          {
            file: "apps/ios/project.yml",
            names: ["COMPILATION_CACHE_CAS_PATH", "COMPILATION_CACHE_ENABLE_CACHING"],
          },
        ]);
        expect(harmfulOverrides(overrides)).toEqual([
          { file: "Plain/App.xcodeproj/project.pbxproj", names: ["SWIFT_OTHER_PREFIX_MAPPINGS"] },
        ]);
        const state = yield* ensureProjectInclude(dir, "/Users/me/.warmbuild/warmbuild.xcconfig", {
          add: true,
        });
        expect(state.packages).toContain("BilletCore");
        expect(yield* packageDependencies(repo({ "project.yml": "name: App\n" }))).toEqual([]);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it("reads package names from specs, project files and manifests", () => {
    expect(packagesIn("project.yml", "packages:\n  A:\n    path: a\n")).toEqual(["A"]);
    expect(packagesIn("project.yml", "packages: [a]\n")).toEqual([]);
    expect(packagesIn("project.yml", "packages: [")).toEqual([]);
    expect(packagesIn("Sub/Package.swift", "let package = Package()\n")).toEqual(["Sub"]);
    expect(packagesIn("Package.swift", "")).toEqual(["Package.swift"]);
  });
});
