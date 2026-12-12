import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { devPaths, xcconfigText } from "../src/dev.ts";
import {
  linkedBuildSettings,
  SOURCE_ROOT,
  unlinkedWarning,
  xcodebuildSettings,
} from "@warmbuild/xcode/flags";
import { type Levels, mapPath, prefixMaps, settingsLevel } from "./xcode-macros.ts";

// The paths a Swift compile puts into its cache key, after the prefix maps Xcode hands it. Equal
// mapped paths on CI and on a Mac are what lets the Mac hit what CI filled; Xcode's own SDK and
// toolchain maps (SWIFT_ENABLE_PREFIX_MAPPING) cover the rest of the command line.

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

// Billet's app target and one of its local Swift packages, which Xcode builds as its own project.
const APP: Target = { projectName: "Billet", dir: "apps/ios" };
const PACKAGE: Target = { projectName: "BilletCore", dir: "packages/ios/core" };
const PROJECTS = new Map([
  [APP.projectName, APP.dir],
  [PACKAGE.projectName, PACKAGE.dir],
]);

const XCODE_27 = "2700";
const XCODE_26 = "2600";

// What Xcode sets for a target of a build with -derivedDataPath.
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

// Files of each kind a compile of `target` names: its sources, its intermediates, products of the
// targets it imports, explicit modules, Xcode's module cache and resolved package checkouts.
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

// The Action's xcconfig (XCODE_XCCONFIG_FILE): `warmbuild flags --link` on the runner.
const actionLevels = (target: Target, xcodeMajor: string, root = SOURCE_ROOT): Levels => [
  targetSettings(CI, target, xcodeMajor),
  settingsLevel(xcodebuildSettings({ ...SERVER, workspace: CI.checkout, sourceRoot: root })),
];

// A developer's Mac with `warmbuild start`: ~/.warmbuild/warmbuild.xcconfig, which finds the
// checkout from SRCROOT.
const devLevels = (target: Target, xcodeMajor: string): Levels => [
  targetSettings(MAC, target, xcodeMajor),
  settingsLevel(xcconfigText(devPaths("/Users/dev/.warmbuild"), PROJECTS).split("\n")),
];

const temp = () => mkdtempSync(join(tmpdir(), "wb-keys-"));

// A root that cannot be linked: a real directory is never replaced.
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
        // xcodebuild arguments outrank the Mac's own xcconfig.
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
    // Products and the module cache stay mapped.
    expect(mac[2]).toBe(ci[2]);
    expect(mac[4]).toBe(ci[4]);
  });

  it("a failed link says the cache still hits and where sources will be looked for", () => {
    const warning = unlinkedWarning("operation not permitted");
    expect(warning).toContain("operation not permitted");
    expect(warning).toContain("still hits");
    expect(warning).toContain(SOURCE_ROOT);
  });
});
