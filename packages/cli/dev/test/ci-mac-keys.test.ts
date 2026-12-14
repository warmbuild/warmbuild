import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { devPaths } from "../src/dev.ts";
import { xcconfigText } from "../src/dev-xcconfig.ts";
import {
  linkedBuildSettings,
  SOURCE_ROOT,
  unlinkedWarning,
  xcodebuildSettings,
} from "@warmbuild/xcode/flags";
import { type Levels, mapPath, prefixMaps, settingsLevel } from "./xcode-macros.ts";

type Machine = { readonly checkout: string; readonly derivedData: string };
type Target = { readonly projectName: string; readonly dir: string };

const CI: Machine = {
  checkout: "/Users/runner/work/billet/billet",
  derivedData: "/Users/runner/work/_temp/app-tests",
};
const MAC: Machine = {
  checkout: "/Users/dev/.worktrees/billet/wb-warm-check",
  derivedData: "/Users/dev/Library/Developer/Xcode/DerivedData/billet-dd",
};

const APP: Target = { projectName: "Billet", dir: "apps/ios" };
const PACKAGE: Target = { projectName: "BilletCore", dir: "packages/ios/core" };
const PROJECTS = new Map([
  [APP.projectName, APP.dir],
  [PACKAGE.projectName, PACKAGE.dir],
]);

const XCODE_27 = "2700";
const XCODE_26 = "2600";

const targetSettings = (machine: Machine, target: Target, xcodeMajor: string) => {
  const objectRoot = `${machine.derivedData}/Build/Intermediates.noindex`;
  return {
    PROJECT_NAME: target.projectName,
    SRCROOT: `${machine.checkout}/${target.dir}`,
    OBJROOT: objectRoot,
    PROJECT_TEMP_DIR: `${objectRoot}/${target.projectName}.build`,
    BUILT_PRODUCTS_DIR: `${machine.derivedData}/Build/Products/Debug-iphonesimulator`,
    MODULE_CACHE_DIR: `${machine.derivedData}/ModuleCache.noindex`,
    XCODE_VERSION_MAJOR: xcodeMajor,
  };
};

const keyedPaths = (machine: Machine, target: Target) => {
  const settings = targetSettings(machine, target, XCODE_27);
  return [
    `${machine.checkout}/${target.dir}/Sources/Persistence/StampLedger.swift`,
    `${settings.PROJECT_TEMP_DIR}/Debug-iphonesimulator/Persistence.build/Persistence.SwiftFileList`,
    `${settings.BUILT_PRODUCTS_DIR}/BilletContracts.swiftmodule/arm64-apple-ios-simulator.swiftmodule`,
    `${settings.OBJROOT}/SwiftExplicitPrecompiledModules/Foundation-1.pcm`,
    `${settings.MODULE_CACHE_DIR}/Swift.swiftmodule`,
    `${machine.derivedData}/SourcePackages/checkouts/swift-collections/Sources/A.swift`,
  ];
};

const mappedPaths = (
  levels: Levels,
  machine: Machine,
  target: Target,
  setting = "SWIFT_OTHER_PREFIX_MAPPINGS",
) => {
  const maps = prefixMaps(levels, setting);
  return keyedPaths(machine, target).map((path) => mapPath(maps, path));
};

const SERVER = { socket: "/tmp/s.sock", casPath: "/tmp/cas" };

const actionLevels = (target: Target, xcodeMajor: string, root = SOURCE_ROOT): Levels => [
  targetSettings(CI, target, xcodeMajor),
  settingsLevel(xcodebuildSettings({ ...SERVER, workspace: CI.checkout, sourceRoot: root })),
];

const devLevels = (target: Target, xcodeMajor: string): Levels => [
  targetSettings(MAC, target, xcodeMajor),
  settingsLevel(xcconfigText(devPaths("/Users/dev/.warmbuild"), PROJECTS).split("\n")),
];

// What `xcodebuild archive` sets: its tasks run as `install`, under ArchiveIntermediates.
const archiveSettings = (machine: Machine) => {
  const archive = `${machine.derivedData}/Build/Intermediates.noindex/ArchiveIntermediates/Billet`;
  const objectRoot = `${archive}/IntermediateBuildFilesPath`;
  return {
    ACTION: "install",
    PROJECT_NAME: APP.projectName,
    OBJROOT: objectRoot,
    PROJECT_TEMP_DIR: `${objectRoot}/${APP.projectName}.build`,
    BUILT_PRODUCTS_DIR: `${archive}/BuildProductsPath/Release-iphoneos`,
    MODULE_CACHE_DIR: `${machine.derivedData}/ModuleCache.noindex`,
    XCODE_VERSION_MAJOR: XCODE_27,
  };
};

// The same app built with `xcodebuild build -configuration Release`.
const releaseBuildSettings = (machine: Machine) => {
  const objectRoot = `${machine.derivedData}/Build/Intermediates.noindex`;
  return {
    ...archiveSettings(machine),
    ACTION: "build",
    OBJROOT: objectRoot,
    PROJECT_TEMP_DIR: `${objectRoot}/${APP.projectName}.build`,
    BUILT_PRODUCTS_DIR: `${machine.derivedData}/Build/Products/Release-iphoneos`,
  };
};

type ActionSettings = ReturnType<typeof archiveSettings>;

const levelsFor = (settings: ActionSettings, machine: Machine): Levels => [
  settings,
  settingsLevel(xcodebuildSettings({ ...SERVER, workspace: machine.checkout })),
];

// A package's module map and a C module's module are under OBJROOT but outside the app's
// PROJECT_TEMP_DIR; the app's Swift keys hold them.
const keyedPathsFor = (settings: ActionSettings, machine: Machine) => [
  `${settings.PROJECT_TEMP_DIR}/Release-iphoneos/Billet.build/Billet.SwiftFileList`,
  `${settings.OBJROOT}/BilletCore.build/Release-iphoneos/Math-t.build/Math.modulemap`,
  `${settings.OBJROOT}/GeneratedModuleMaps-iphoneos/Math.modulemap`,
  `${settings.BUILT_PRODUCTS_DIR}/BilletCore.swiftmodule/arm64-apple-ios.swiftmodule`,
  `${machine.derivedData}/SDKExplicitPrecompiledModules/Foundation-1.pcm`,
  `${machine.derivedData}/SourcePackages/checkouts/swift-collections/Sources/A.swift`,
];

const mappedFor = (settings: ActionSettings, machine: Machine) => {
  const maps = prefixMaps(levelsFor(settings, machine), "SWIFT_OTHER_PREFIX_MAPPINGS");
  return keyedPathsFor(settings, machine).map((path) => mapPath(maps, path));
};

const temp = () => mkdtempSync(join(tmpdir(), "wb-keys-"));

const unlinkableRoot = () => {
  const root = join(temp(), "src");
  mkdirSync(root);
  writeFileSync(join(root, "keep"), "");
  return root;
};

describe("a Mac's keys match CI's", () => {
  it.effect("`warmbuild run` maps the checkout like CI, even when the link fails", () =>
    Effect.gen(function* () {
      const root = unlinkableRoot();
      const workspace = MAC.checkout;
      const { settings, link } = yield* linkedBuildSettings({ ...SERVER, workspace }, root);
      expect(link.linked).toBe(false);
      for (const target of [APP, PACKAGE]) {
        const mac = [targetSettings(MAC, target, XCODE_27), settingsLevel(settings)];
        const ci = actionLevels(target, XCODE_27, root);
        expect(mappedPaths(mac, MAC, target)).toEqual(mappedPaths(ci, CI, target));
        const clang = "CLANG_OTHER_PREFIX_MAPPINGS";
        expect(mappedPaths(mac, MAC, target, clang)).toEqual(mappedPaths(ci, CI, target, clang));
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it("the mapped paths hold neither machine's checkout nor DerivedData", () => {
    const mapped = mappedPaths(actionLevels(PACKAGE, XCODE_27), CI, PACKAGE).join("\n");
    expect(mapped).not.toContain(CI.checkout);
    expect(mapped).not.toContain(CI.derivedData);
    expect(mapped).toContain(`${SOURCE_ROOT}/packages/ios/core/Sources/`);
  });

  it("Xcode on a linked Mac maps the app and its local packages like CI", () => {
    for (const target of [APP, PACKAGE]) {
      const ci = mappedPaths(actionLevels(target, XCODE_27), CI, target);
      expect(mappedPaths(devLevels(target, XCODE_27), MAC, target)).toEqual(ci);
    }
  });

  it("Xcode 26 keeps Swift sources at their own paths, so only CI's paths hit there", () => {
    const ci = mappedPaths(actionLevels(APP, XCODE_26), CI, APP);
    const mac = mappedPaths(devLevels(APP, XCODE_26), MAC, APP);
    expect(ci[0]).toBe(keyedPaths(CI, APP)[0]);
    expect(mac[0]).not.toBe(ci[0]);
    expect(mac[2]).toBe(ci[2]);
    expect(mac[4]).toBe(ci[4]);
  });

  it("an archive maps DerivedData's own folders, so runners with other paths share its keys", () => {
    const other: Machine = { ...CI, derivedData: "/Users/runner/work/_temp/dd-elsewhere" };
    const mapped = mappedFor(archiveSettings(CI), CI);
    expect(mappedFor(archiveSettings(other), other)).toEqual(mapped);
    expect(mapped.join("\n")).not.toContain(CI.derivedData);
  });

  it("a Release build maps its intermediates like an archive, so it fills the archive's keys", () => {
    const archived = mappedFor(archiveSettings(CI), CI);
    expect(mappedFor(releaseBuildSettings(CI), CI)).toEqual(archived);
  });

  it("a failed link says the cache still hits and where sources will be looked for", () => {
    const warning = unlinkedWarning("operation not permitted");
    expect(warning).toContain("operation not permitted");
    expect(warning).toContain("still hits");
    expect(warning).toContain(SOURCE_ROOT);
  });
});
