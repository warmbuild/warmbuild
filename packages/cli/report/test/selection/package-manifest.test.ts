import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { inRepo, type Repo, run } from "./repo.ts";

const TOOLS_VERSION = "// swift-tools-version: 6.0\n";

const swiftTesting = (name: string) =>
  `import Testing\n@Suite struct ${name} {\n  @Test func works() {}\n}\n`;

const OTHER_PACKAGE = {
  "other/Package.swift": `${TOOLS_VERSION}let dependencies = [.package(path: "../pkg")]\n`,
  "other/Tests/OtherTests/OtherTests.swift": swiftTesting("OtherTests"),
};

const UNRELATED_PACKAGE = {
  "unrelated/Package.swift": TOOLS_VERSION,
  "unrelated/Tests/UnrelatedTests/UnrelatedTests.swift": swiftTesting("UnrelatedTests"),
};

const TUIST_APP = {
  "tuist/Project.swift": "",
  "tuist/TuistTests/TuistTests.swift": swiftTesting("TuistTests"),
};

const commitBase = (r: Repo, files: Record<string, string>) => {
  if (Object.keys(files).length === 0) return r.base;
  r.write(files);
  return r.commit("more packages");
};

const selectedIds = (files: Record<string, string>, beforeChange: Record<string, string> = {}) =>
  inRepo((r) =>
    Effect.gen(function* () {
      const base = commitBase(r, beforeChange);
      r.write(files);
      return yield* run(r, base);
    }),
  );

describe("package manifest", () => {
  it.effect("runs the tests of the package whose manifest changed and nothing else", () =>
    Effect.gen(function* () {
      const s = yield* selectedIds(
        { "pkg/Package.swift": `${TOOLS_VERSION}// platforms\n` },
        UNRELATED_PACKAGE,
      );
      expect(s.all).toBe(false);
      expect(s.ids).toEqual(["CoreTests/ClockTests"]);
      expect(s.reason).toBe("project targets changed: CoreTests");
    }),
  );

  it.effect("adds the packages that depend on it by path, through other packages too", () =>
    Effect.gen(function* () {
      const transitive = {
        "top/Package.swift": `${TOOLS_VERSION}let dependencies = [.package(path: "../other")]\n`,
        "top/Tests/TopTests/TopTests.swift": swiftTesting("TopTests"),
      };
      const s = yield* selectedIds(
        { "pkg/Package.swift": `${TOOLS_VERSION}// changed\n` },
        { ...OTHER_PACKAGE, ...UNRELATED_PACKAGE, ...transitive },
      );
      expect(s.all).toBe(false);
      expect(s.ids).toEqual(["CoreTests/ClockTests", "OtherTests/OtherTests", "TopTests/TopTests"]);
    }),
  );

  it.effect("adds the app tests when the app's project names the package", () =>
    Effect.gen(function* () {
      const s = yield* selectedIds(
        { "pkg/Package.swift": `${TOOLS_VERSION}// changed\n` },
        { "app/project.yml": "name: App\npackages:\n  Core:\n    path: ../pkg\n" },
      );
      expect(s.all).toBe(false);
      expect(s.ids).toEqual([
        "AppTests/CheckoutTests",
        "AppTests/PriceTests",
        "AppTests/profileName()",
        "AppUITests/FlowTests",
        "CoreTests/ClockTests",
      ]);
    }),
  );

  it.effect("runs everything when an external dependency's version changes", () =>
    Effect.gen(function* () {
      const remote = (version: string) =>
        `${TOOLS_VERSION}let dependencies = [\n  .package(\n    url: "https://example.com/a.git",\n    from: "${version}"\n  ),\n]\n`;
      const s = yield* selectedIds(
        { "pkg/Package.swift": remote("2.0.0") },
        {
          "pkg/Package.swift": remote("1.0.0"),
        },
      );
      expect(s.all).toBe(true);
      expect(s.reason).toBe("pkg/Package.swift changed (an external dependency changed)");
    }),
  );

  it.effect("ignores a comment that mentions a dependency", () =>
    Effect.gen(function* () {
      const s = yield* selectedIds({
        "pkg/Package.swift": `${TOOLS_VERSION}// .package(url: "https://example.com/a.git")\n`,
      });
      expect(s.all).toBe(false);
    }),
  );

  it.effect("runs everything when the manifest cannot be attributed to one package", () =>
    Effect.gen(function* () {
      const cases: Array<[Record<string, string>, Record<string, string>, RegExp]> = [
        [{ "Package.swift": TOOLS_VERSION }, { "Package.swift": "//\n" }, /root package/],
        [{ "extra/Package.swift": TOOLS_VERSION }, {}, /added or removed/],
        [
          { "pkg/Package.swift": `${TOOLS_VERSION}//\n` },
          TUIST_APP,
          /tuist has no project to read/,
        ],
      ];
      for (const [files, beforeChange, reason] of cases) {
        const s = yield* selectedIds(files, beforeChange);
        expect(s.all).toBe(true);
        expect(s.reason).toMatch(reason);
      }
    }),
  );
});
