import { describe, expect, it } from "@effect/vitest";
import { schemeTargets } from "@warmbuild/selection/project/schemes";
import { packageTargets, xcodebuildSelection } from "@warmbuild/selection/xcodebuild-selection";
import { swiftFilter } from "@warmbuild/selection/swift-filter";

describe("the scheme's test targets", () => {
  const spec = `name: App
targets:
  App:
    type: application
  AppTests:
    type: bundle.unit-test
  AppUITests:
    type: bundle.ui-testing
  Widget:
    type: app-extension
    scheme:
      testTargets: [WidgetTests]
  WidgetTests:
    type: bundle.unit-test
schemes:
  App:
    test:
      targets:
        - AppTests
        - name: AppUITests
        - package: Core/CoreTests
  Planned:
    test:
      testPlans:
        - path: App.xctestplan
`;
  const files: Record<string, string> = {
    "ios/project.yml": spec,
    "ios/App.xctestplan": JSON.stringify({ testTargets: [{ target: { name: "AppTests" } }] }),
    "Legacy/Legacy.xcodeproj/xcshareddata/xcschemes/Legacy.xcscheme": `<Scheme><TestAction><Testables><TestableReference><BuildableReference BuildableIdentifier="primary" BlueprintName="LegacyTests" BuildableName="LegacyTests.xctest"></BuildableReference></TestableReference></Testables></TestAction></Scheme>`,
    "Legacy/Legacy.xcodeproj/project.pbxproj": `\t\tA1 /* LegacyTests */ = {\n\t\t\tisa = PBXNativeTarget;\n\t\t\tname = LegacyTests;\n\t\t\tproductType = "com.apple.product-type.bundle.unit-test";\n\t\t};\n\t\tA2 /* Legacy */ = {\n\t\t\tisa = PBXNativeTarget;\n\t\t\tname = Legacy;\n\t\t\tproductType = "com.apple.product-type.application";\n\t\t};\n`,
  };
  const read = (p: string) => files[p] ?? null;
  const sorted = (s: ReadonlySet<string> | null) => (s ? [...s].sort() : null);

  it("reads a named XcodeGen scheme, a target's own scheme and test plans, or every test target", () => {
    const yml = ["ios/project.yml", "ios/App.xctestplan"];
    expect(sorted(schemeTargets(yml, read, "App").targets)).toEqual([
      "AppTests",
      "AppUITests",
      "CoreTests",
    ]);
    expect(sorted(schemeTargets(yml, read, "Widget").targets)).toEqual(["WidgetTests"]);
    expect(sorted(schemeTargets(yml, read, "Planned").targets)).toEqual(["AppTests"]);
    expect(sorted(schemeTargets(yml, read).targets)).toEqual([
      "AppTests",
      "AppUITests",
      "WidgetTests",
    ]);
    expect(schemeTargets(yml, read, "Missing").targets).toBeNull();
  });

  it("reads a shared .xcscheme or the project file without XcodeGen", () => {
    const legacy = Object.keys(files).filter((p) => p.startsWith("Legacy/"));
    expect(sorted(schemeTargets(legacy, read, "Legacy").targets)).toEqual(["LegacyTests"]);
    expect(sorted(schemeTargets(legacy, read).targets)).toEqual(["LegacyTests"]);
    expect(schemeTargets([], read).targets).toBeNull();
  });
});

describe("xcodebuild arguments for a scheme", () => {
  const selection = (ids: Array<string>) => ({
    all: false,
    reason: "1 Swift file changed",
    changed: 1,
    files: [],
    targets: ["AppTests", "AppUITests", "CoreTests"],
    ids,
    selectedTests: ids.length,
    totalTests: 100,
    why: new Map<string, string>(),
  });
  const scope = {
    targets: new Set(["AppTests", "AppUITests"]),
    packageTarget: (t: string) => t === "CoreTests",
  };

  it("leaves Swift package test targets to swift test", () => {
    expect(
      xcodebuildSelection(selection(["AppTests/CartTests", "CoreTests/InkTests"]), scope),
    ).toEqual({ tests: "some", args: ["-only-testing:AppTests/CartTests"], reason: null });
    expect(xcodebuildSelection(selection(["CoreTests/InkTests"]), scope)).toEqual({
      tests: "none",
      args: ["-skip-testing:AppTests", "-skip-testing:AppUITests"],
      reason: null,
    });
    expect(swiftFilter(selection(["CoreTests/InkTests"]))).toBe("^CoreTests\\.InkTests/");
  });

  it("runs everything when a selected target is neither the scheme's nor a package's, or the scheme is unknown", () => {
    expect(xcodebuildSelection(selection(["StrayTests/X"]), scope)).toEqual({
      tests: "all",
      args: [],
      reason: "StrayTests is not a test target of the scheme",
    });
    expect(
      xcodebuildSelection(selection(["AppTests/X"]), { targets: null, packageTarget: () => false })
        .tests,
    ).toBe("all");
  });

  it("leaves a selected test target of another scheme to that scheme", () => {
    const appScheme = {
      targets: new Set(["AppTests"]),
      projectTargets: new Set(["AppTests", "AppUITests"]),
      packageTarget: () => false,
    };
    expect(
      xcodebuildSelection(selection(["AppTests/CartTests", "AppUITests/LaunchTests"]), appScheme),
    ).toEqual({ tests: "some", args: ["-only-testing:AppTests/CartTests"], reason: null });
    expect(xcodebuildSelection(selection(["AppUITests/LaunchTests"]), appScheme)).toEqual({
      tests: "none",
      args: ["-skip-testing:AppTests"],
      reason: null,
    });
    expect(xcodebuildSelection(selection(["StrayTests/X"]), appScheme)).toEqual({
      tests: "all",
      args: [],
      reason: "StrayTests is not a test target of the scheme",
    });
  });

  it("tells package test directories from app ones by the nearest root", () => {
    const paths = [
      "ios/project.yml",
      "packages/core/Package.swift",
      "packages/core/Tests/CoreTests/InkTests.swift",
      "ios/AppTests/CartTests.swift",
    ];
    const files = [
      {
        path: "packages/core/Tests/CoreTests/InkTests.swift",
        target: "CoreTests",
        suites: ["InkTests"],
        tests: 1,
        ui: false,
      },
      {
        path: "ios/AppTests/CartTests.swift",
        target: "AppTests",
        suites: ["CartTests"],
        tests: 1,
        ui: false,
      },
    ];
    const isPackage = packageTargets(paths, files);
    expect([isPackage("CoreTests"), isPackage("AppTests"), isPackage("Nothing")]).toEqual([
      true,
      false,
      false,
    ]);
  });
});
