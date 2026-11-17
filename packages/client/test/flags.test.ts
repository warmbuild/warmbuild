import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { linkSourceRoot, SOURCE_ROOT, xcodebuildSettings } from "../src/Flags.ts";

const temp = () => mkdtempSync(join(tmpdir(), "wb-flags-"));

describe("source root", () => {
  it.effect("links the canonical root to the workspace and replaces a stale link", () =>
    Effect.gen(function* () {
      const dir = temp();
      const root = join(dir, "warmbuild", "src");
      const a = join(dir, "a");
      const b = join(dir, "b");
      mkdirSync(a);
      mkdirSync(b);
      expect(yield* linkSourceRoot(a, root)).toEqual({ linked: true });
      expect(readlinkSync(root)).toBe(a);
      expect(yield* linkSourceRoot(b, root)).toEqual({ linked: true });
      expect(readlinkSync(root)).toBe(b);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("leaves a real directory or file alone", () =>
    Effect.gen(function* () {
      const dir = temp();
      const asDir = join(dir, "src-dir");
      mkdirSync(asDir);
      writeFileSync(join(asDir, "keep"), "x");
      expect(yield* linkSourceRoot(dir, asDir)).toMatchObject({ linked: false });
      expect(lstatSync(asDir).isDirectory()).toBe(true);
      const asFile = join(dir, "src-file");
      writeFileSync(asFile, "x");
      expect(yield* linkSourceRoot(dir, asFile)).toMatchObject({ linked: false });
      expect(lstatSync(asFile).isFile()).toBe(true);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("replaces a dangling link", () =>
    Effect.gen(function* () {
      const dir = temp();
      const root = join(dir, "src");
      symlinkSync(join(dir, "gone"), root);
      expect(yield* linkSourceRoot(dir, root)).toEqual({ linked: true });
      expect(readlinkSync(root)).toBe(dir);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("xcodebuild settings", () => {
  const settings = (sourceRoot?: string) =>
    Object.fromEntries(
      xcodebuildSettings({
        socket: "/s.sock",
        casPath: "/cas",
        workspace: "/Users/runner/work/app/app",
        sourceRoot,
      }).map((s) => {
        const at = s.indexOf("=");
        return [s.slice(0, at), s.slice(at + 1)];
      }),
    );

  it.effect(
    "maps the workspace to the linked root in Swift and Clang alike, after the build products",
    () =>
      Effect.gen(function* () {
        const s = settings(SOURCE_ROOT);
        const maps = [
          "$(PROJECT_TEMP_DIR)=/tmp/warmbuild/derived/temp",
          "$(BUILT_PRODUCTS_DIR)=/tmp/warmbuild/derived/products",
          "$(MODULE_CACHE_DIR)=/tmp/warmbuild/derived/root/ModuleCache.noindex",
          "$(WARMBUILD_DERIVED_DATA)=/tmp/warmbuild/derived/root",
          "/Users/runner/work/app/app=/tmp/warmbuild/src",
        ].join(" ");
        expect(s.WARMBUILD_SWIFT_MAPS_all).toBe(maps);
        // Xcode 26's Swift compiler crashes on a diagnostic when a map renames a source file: it
        // gets the maps that cover none, every other Xcode gets them all.
        expect(s.WARMBUILD_SWIFT_MAPS_withoutSources).toBe(
          [
            "$(BUILT_PRODUCTS_DIR)=/tmp/warmbuild/derived/products",
            "$(MODULE_CACHE_DIR)=/tmp/warmbuild/derived/root/ModuleCache.noindex",
          ].join(" "),
        );
        expect(s.WARMBUILD_SWIFT_MAPS_FOR_XCODE_2600).toBe("withoutSources");
        expect(s.WARMBUILD_SWIFT_MAPS_KIND).toBe(
          "$(WARMBUILD_SWIFT_MAPS_FOR_XCODE_$(XCODE_VERSION_MAJOR):default=all)",
        );
        expect(s.SWIFT_OTHER_PREFIX_MAPPINGS).toBe(
          "$(WARMBUILD_SWIFT_MAPS_$(WARMBUILD_SWIFT_MAPS_KIND))",
        );
        // The compilers match prefixes as text: DerivedData without `..` in it.
        expect(s.WARMBUILD_DERIVED_DATA).toBe("$(WARMBUILD_DERIVED_DATA_RAW:standardizepath)");
        expect(s.WARMBUILD_DERIVED_DATA_RAW).toBe("$(OBJROOT)/../..");
        expect(s.CLANG_OTHER_PREFIX_MAPPINGS).toBe(maps);
        expect(s.SWIFT_ENABLE_PROJECT_PREFIX_MAPPING).toBe("NO");
        expect(s.CLANG_ENABLE_PROJECT_PREFIX_MAPPING).toBe("NO");
        expect(Object.values(s).join(" ")).not.toContain("/^");
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps the workspace's own path when the link failed", () =>
    Effect.gen(function* () {
      expect(settings(undefined).WARMBUILD_SWIFT_MAPS_all).not.toContain(
        "/Users/runner/work/app/app",
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
