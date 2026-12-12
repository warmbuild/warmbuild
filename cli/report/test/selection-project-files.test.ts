import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { namedByProjects } from "@warmbuild/selection/project-files";
import { defaultOptions, select } from "@warmbuild/selection/select";
import { projectChange } from "@warmbuild/selection/xcode-gen";
import { inRepo, run, trees } from "./selection-repo.ts";

describe("files an Xcode project does not build from", () => {
  const pbxproj = [
    '\t\tA1 /* Mac */ = {isa = PBXFileSystemSynchronizedRootGroup; path = Mac; sourceTree = "<group>"; };',
    '\t\tA2 /* MacTests */ = {isa = PBXFileSystemSynchronizedRootGroup; path = MacTests; sourceTree = "<group>"; };',
    '\t\t\tshellScript = "\\"$(SRCROOT)/scripts/gen.sh\\"\\n";',
    "",
  ].join("\n");

  it("knows a top-level entry by the project's groups, references and scripts", () => {
    expect(namedByProjects("mac", "mac/Mac/Data.json", [pbxproj])).toBe(true);
    expect(namedByProjects("mac", "mac/scripts/config.json", [pbxproj])).toBe(true);
    expect(namedByProjects("mac", "mac/appcast.xml", [pbxproj])).toBe(false);
    expect(namedByProjects("mac", "mac/site/index.html", [pbxproj])).toBe(false);
    expect(namedByProjects("", "Machine/x.json", [pbxproj])).toBe(false);
    expect(namedByProjects("", "appcast.xml", [])).toBe(true);
  });

  it.effect("selects nothing for them, and runs everything for a resource the project holds", () =>
    inRepo((r) =>
      Effect.gen(function* () {
        r.write({
          "mac/Mac.xcodeproj/project.pbxproj": pbxproj,
          "mac/Mac/Note.swift": "struct Note {}\n",
          "mac/Mac/Data.json": "{}\n",
          "mac/MacTests/NoteTests.swift":
            "import Testing\n@testable import Mac\n@Test func note() { _ = Note() }\n",
          "mac/appcast.xml": "<rss/>\n",
          "mac/site/index.html": "<p>\n",
          "mac/scripts/config.json": "{}\n",
        });
        const base = r.commit("mac app");
        r.write({ "mac/appcast.xml": "<rss></rss>\n", "mac/site/index.html": "<p>new\n" });
        const unbuilt = yield* run(r, base);
        expect([unbuilt.all, unbuilt.ids, unbuilt.reason]).toEqual([
          false,
          [],
          "no project or test file changed",
        ]);
        r.write({ "mac/Mac/Data.json": '{"a":1}\n' });
        expect((yield* run(r, base)).reason).toMatch(/Data\.json changed \(a resource/);
      }),
    ),
  );

  it.effect("keeps every file of a project whose project file it cannot read", () =>
    inRepo((r) =>
      Effect.gen(function* () {
        r.write({ "mac/Mac.xcodeproj/project.pbxproj": pbxproj, "mac/appcast.xml": "<rss/>\n" });
        const base = r.commit("mac app");
        r.write({ "mac/appcast.xml": "<rss></rss>\n" });
        const t = yield* trees(r, base);
        const unread = { ...t.head, manifests: new Map() };
        const s = select({ ...t.base, manifests: new Map() }, unread, t.changed, defaultOptions);
        expect(s.reason).toMatch(/appcast\.xml changed \(a resource/);
      }),
    ),
  );
});

describe("project.yml changes", () => {
  const spec = (over: { appTests?: string; widget?: string; settings?: string } = {}) => `name: App
settings:
  SWIFT_VERSION: "${over.settings ?? "6.0"}"
targets:
  App:
    type: application
    dependencies:
      - target: Widget
  Widget:
    type: app-extension
    settings:
      MARKETING_VERSION: "${over.widget ?? "1"}"
  Tool:
    type: tool
  AppTests:
    type: bundle.unit-test
    dependencies:
      - target: App
    settings:
      SWIFT_STRICT_CONCURRENCY: ${over.appTests ?? "minimal"}
  AppUITests:
    type: bundle.ui-testing
    dependencies:
      - target: App
`;

  it("runs the tests of the changed targets and their dependents only, when only target blocks change", () => {
    expect(projectChange(spec(), spec({ appTests: "complete" }))).toEqual({
      all: false,
      changed: ["AppTests"],
      tests: ["AppTests"],
    });
    expect(projectChange(spec(), spec({ widget: "2" }))).toEqual({
      all: false,
      changed: ["Widget"],
      tests: ["AppTests", "AppUITests"],
    });
    expect(projectChange(spec(), spec({ settings: "5.10" }))).toEqual({
      all: true,
      reason: "its settings changed",
    });
    expect(projectChange(spec(), "targets: [").all).toBe(true);
    expect(projectChange(spec(), spec().replace("  Tool:\n    type: tool\n", ""))).toEqual({
      all: false,
      changed: ["Tool"],
      tests: [],
    });
  });

  it.effect(
    "selects those targets' tests in a pull request, and runs everything for anything else",
    () =>
      inRepo((r) =>
        Effect.gen(function* () {
          r.write({ "app/project.yml": spec() });
          const base = r.commit("spec");
          r.write({ "app/project.yml": spec({ appTests: "complete" }) });
          const s = yield* run(r, base);
          expect([s.all, s.ids]).toEqual([
            false,
            ["AppTests/CheckoutTests", "AppTests/PriceTests", "AppTests/profileName()"],
          ]);
          expect(s.why.get("app/AppTests/PriceTests.swift")).toBe(
            "app/project.yml: AppTests changed",
          );
          r.write({ "app/project.yml": spec({ appTests: "complete", settings: "5.10" }) });
          expect(yield* run(r, base)).toMatchObject({
            all: true,
            reason: "app/project.yml changed (its settings changed)",
          });
          r.write({ "app/project.yml": spec({ widget: "3" }) });
          expect((yield* run(r, base)).ids).toContain("AppUITests/FlowTests");
        }),
      ),
  );
});
