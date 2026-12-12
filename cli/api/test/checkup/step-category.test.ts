import { describe, expect, it } from "@effect/vitest";
import { commandFor, stepCategory, workflowSteps } from "../../src/checkup/step-category.ts";

describe("stepCategory", () => {
  it.each([
    ["Set up job", undefined, "setup"],
    ["Complete job", undefined, "setup"],
    ["Run actions/checkout@v4", undefined, "checkout"],
    ["Post Run actions/checkout@v4", undefined, "checkout"],
    ["Select Xcode", undefined, "xcode"],
    ["Run sudo xcode-select -s /Applications/Xcode_26.2.app", undefined, "xcode"],
    ["Install XcodeGen", undefined, "dependencies"],
    ["Run xcodebuild -resolvePackageDependencies", undefined, "dependencies"],
    ["Cache SwiftPM packages", undefined, "dependencies"],
    ["Run xcodebuild test -scheme App", undefined, "test"],
    ["Run xcodebuild build-for-testing -scheme App", undefined, "build"],
    ["Run xcodebuild test-without-building -scheme App", undefined, "test"],
    ["Build Wikipedia for testing", undefined, "build"],
    ["xcodebuild Reminders", undefined, "build"],
    ["Run swift test", undefined, "test"],
    ["Run tests", undefined, "test"],
    ["Archive universal app", undefined, "build"],
    ["Run swiftlint", undefined, "lint"],
    ["Upload Result File", undefined, "upload"],
    ["Boot simulator", undefined, "other"],
  ] as const)("%s is %s", (name, command, category) => {
    expect(stepCategory(name, command)).toBe(category);
  });

  it("goes by the command a named step runs", () => {
    const command = "set -o pipefail && xcodebuild -scheme 'Alamofire iOS' clean test | xcbeautify";
    expect(stepCategory("macOS 26, Xcode 26.2, Swift 6.2.3", command)).toBe("test");
    expect(stepCategory("macOS 26, Xcode 26.2, Swift 6.2.3")).toBe("other");
  });

  it("ignores a script's ordinary words and falls back to the name", () => {
    const command = "hdiutil create -volname Orchard -format UDZO Orchard.dmg";
    expect(stepCategory("Create DMG", command)).toBe("other");
    expect(stepCategory("Notarize DMG", "xcrun notarytool submit Orchard.dmg")).toBe("upload");
  });
});

describe("commandFor", () => {
  const steps = workflowSteps(`
jobs:
  test:
    steps:
      - uses: actions/checkout@v4
      - run: |
          xcodebuild test -scheme App
          echo done
      - name: Test \${{ matrix.platform }}
        run: xcodebuild test -destination "\${{ matrix.destination }}"
      - name: Build release
        run: xcodebuild build -configuration Release
      - name: \${{ matrix.name }}
        run: xcodebuild build -scheme Everything
`);

  it("finds a step by its exact name before any template", () => {
    expect(commandFor(steps, "Build release")).toBe("xcodebuild build -configuration Release");
  });

  it("finds a name with an expression by what GitHub shows", () => {
    expect(commandFor(steps, "Test iOS")).toContain("-destination");
  });

  it("finds an unnamed step by its first line, and an action by its reference", () => {
    expect(commandFor(steps, "Run xcodebuild test -scheme App")).toContain("echo done");
    expect(commandFor(steps, "Run actions/checkout@v4")).toBe("actions/checkout@v4");
    expect(commandFor(steps, "Post Run actions/checkout@v4")).toBe("actions/checkout@v4");
  });

  it("uses a step named only by an expression as the last resort", () => {
    expect(commandFor(steps, "iOS 26.2")).toBe("xcodebuild build -scheme Everything");
  });

  it("reads nothing from a file that does not parse", () => {
    expect(workflowSteps("jobs: [")).toEqual([]);
    expect(commandFor([], "Build")).toBeUndefined();
  });
});
