import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { testWorkflows } from "@warmbuild/selection/git";
import { defaultOptions, select } from "@warmbuild/selection/select";
import { swiftFilter } from "@warmbuild/selection/swift-filter";
import { xcodebuildArgs } from "@warmbuild/selection/xcodebuild-selection";
import { inRepo, run, trees } from "./selection-repo.ts";

const runsEverything = (files: Record<string, string>, reason: RegExp) =>
  inRepo((r) =>
    Effect.gen(function* () {
      r.write(files);
      const s = yield* run(r, r.base);
      expect(s.all).toBe(true);
      expect(s.reason).toMatch(reason);
      expect(xcodebuildArgs(s)).toEqual([]);
      expect(swiftFilter(s)).toBeNull();
    }),
  );

const generatedFiles = (count: number) =>
  Object.fromEntries(
    Array.from({ length: count }, (_, i) => [`app/App/Gen${i}.swift`, `struct Gen${i} {}\n`]),
  );

describe("selection", () => {
  it.effect(
    "runs the tests a change reaches within two references, and UI tests on any app change",
    () =>
      inRepo((r) =>
        Effect.gen(function* () {
          r.write({
            "app/App/Price.swift":
              "struct Price { let cents: Int; var euros: Int { cents / 100 } }\n",
          });
          const s = yield* run(r, r.base);
          expect(s.all).toBe(false);
          expect(s.ids).toEqual([
            "AppTests/CheckoutTests",
            "AppTests/PriceTests",
            "AppUITests/FlowTests",
          ]);
          expect(s.why.get("app/AppTests/CheckoutTests.swift")).toBe("app/App/Price.swift");
          expect([s.selectedTests, s.totalTests]).toEqual([4, 6]);
          expect(xcodebuildArgs(s)).toEqual([
            "-only-testing:AppTests/CheckoutTests",
            "-only-testing:AppTests/PriceTests",
            "-only-testing:AppUITests/FlowTests",
          ]);
        }),
      ),
  );

  it.effect("stops at the reference limit", () =>
    inRepo((r) =>
      Effect.gen(function* () {
        r.write({ "app/App/Price.swift": "struct Price { let cents: Int }\n// changed\n" });
        const t = yield* trees(r, r.base);
        const s = select(t.base, t.head, t.changed, { ...defaultOptions, depth: 1 });
        expect(s.ids).toEqual(["AppTests/PriceTests", "AppUITests/FlowTests"]);
      }),
    ),
  );

  it.effect("selects changed tests, fixtures' directory, and nothing for unrelated files", () =>
    inRepo((r) =>
      Effect.gen(function* () {
        r.write({
          "pkg/Tests/CoreTests/ClockTests.swift":
            "import Testing\nimport Core\n@Suite struct ClockTests {\n  @Test func ticks() {}\n  @Test func tocks() {}\n}\n",
        });
        const s = yield* run(r, r.base);
        expect(s.ids).toEqual(["CoreTests/ClockTests"]);
        expect(swiftFilter(s)).toBe("^CoreTests\\.ClockTests/");
        r.commit("tests");
        r.write({
          "app/AppTests/Fixtures/profile.json": '{"a":1}\n',
          "README.md": "# changed\n",
          ".github/workflows/site.yml": "jobs: {}\n",
        });
        const fixtures = yield* run(r, r.base);
        expect(fixtures.all).toBe(false);
        expect(fixtures.ids).toContain("AppTests/profileName()");
        expect(swiftFilter({ ...fixtures, ids: ["AppTests/profileName()"] })).toBe(
          "^AppTests\\.profileName\\(",
        );
      }),
    ),
  );

  it.effect("runs nothing but says so when no project file changed", () =>
    inRepo((r) =>
      Effect.gen(function* () {
        r.write({ "README.md": "# changed\n" });
        const s = yield* run(r, r.base);
        expect([s.all, s.ids, s.reason]).toEqual([false, [], "no project or test file changed"]);
        expect(xcodebuildArgs(s)).toEqual([
          "-skip-testing:AppTests",
          "-skip-testing:AppUITests",
          "-skip-testing:CoreTests",
        ]);
      }),
    ),
  );

  it.effect(
    "runs everything for manifests, test workflows, shared resources and large changes",
    () =>
      Effect.gen(function* () {
        const cases: Array<[Record<string, string>, RegExp]> = [
          [{ "pkg/Package.swift": "// swift-tools-version: 6.1\n" }, /Package\.swift changed/],
          [{ "app/project.yml": "name: App2\n" }, /project\.yml changed/],
          [{ "app/App/Assets.xcassets/Contents.json": '{"info":{}}\n' }, /a resource/],
          [generatedFiles(41), /41 files changed/],
        ];
        for (const [files, reason] of cases) {
          yield* runsEverything(files, reason);
        }
        yield* inRepo((r) =>
          Effect.gen(function* () {
            r.write({
              ".github/workflows/ios.yml":
                "jobs: { test: { steps: [ { run: xcodebuild test -quiet } ] } }\n",
            });
            const t = yield* trees(r, r.base);
            expect(yield* testWorkflows(r.dir, t.head)).toEqual(
              new Set([".github/workflows/ios.yml"]),
            );
            const s = select(t.base, t.head, t.changed, {
              ...defaultOptions,
              testWorkflows: new Set([".github/workflows/ios.yml"]),
            });
            expect(s.all).toBe(true);
          }),
        );
      }),
  );

  it.effect("adds always-run suites and a seeded sample", () =>
    inRepo((r) =>
      Effect.gen(function* () {
        r.write({ "README.md": "# changed\n" });
        const { head, base, changed } = yield* trees(r, r.base);
        expect(
          select(base, head, changed, { ...defaultOptions, always: ["AppTests/CheckoutTests"] })
            .ids,
        ).toEqual(["AppTests/CheckoutTests"]);
        const all = select(base, head, changed, { ...defaultOptions, sample: 1, seed: "x" });
        expect(all.ids).toHaveLength(5);
        const a = select(base, head, changed, { ...defaultOptions, sample: 0.5, seed: "abc" }).ids;
        expect(
          select(base, head, changed, { ...defaultOptions, sample: 0.5, seed: "abc" }).ids,
        ).toEqual(a);
      }),
    ),
  );
});
