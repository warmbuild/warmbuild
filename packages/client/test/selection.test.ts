import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { changedPaths, commitTree, resolveBase, worktree } from "../src/selection/Git.ts";
import { defaultOptions, packageTargets, select, swiftFilter, targetOf, xcodebuildArgs, xcodebuildSelection } from "../src/selection/Select.ts";
import { schemeTargets } from "../src/selection/Schemes.ts";
import { scanSwift, stripSwift } from "../src/selection/SwiftSource.ts";
import { projectChange } from "../src/selection/XcodeGen.ts";
import { formatTestStats } from "../src/selection/TestStats.ts";
import { mergedOf } from "../src/report-inputs.ts";
import { inReport } from "./report-harness.ts";

describe("Swift scanner", () => {
  it("blanks comments and strings, nested comments and raw strings included", () => {
    const out = stripSwift(`let a = "Foo \\"Bar\\"" // Baz\n/* Qux /* Nested */ Still */ let b = #"Raw "Quoted""#\nlet c = """\nMulti\n"""`);
    expect(out).not.toMatch(/Foo|Bar|Baz|Qux|Nested|Still|Raw|Quoted|Multi/);
    expect(out.split("\n")).toHaveLength(5);
  });

  it("finds top-level declarations, extensions and suites, not nested types", () => {
    const facts = scanSwift(`
import Testing
@testable import App

@Suite("Pricing")
struct PriceTests {
  enum CodingKeys: String { case a }
  @Test func roundsDown() { #expect(Price(cents: 1).value == 0) }
  @Test(arguments: [1, 2])
  func adds(_ n: Int) {}
}

extension PriceTests {
  @Test func more() {}
}

@Test func freeStanding() { _ = Cart() }
`);
    expect(facts.declares).toEqual(["PriceTests"]);
    expect(facts.extends).toEqual(["PriceTests"]);
    expect([...facts.suites].sort()).toEqual(["PriceTests", "freeStanding()"]);
    expect(facts.tests).toBe(4);
    expect(facts.mentions).toEqual(expect.arrayContaining(["Price", "Cart"]));
    expect(facts.mentions).not.toContain("Pricing");
  });

  it("counts XCTest methods only in XCTest files, and spots UI tests", () => {
    const xc = scanSwift(`import XCTest\nfinal class LoginUITests: XCTestCase {\n  func testSignIn() throws {\n    let app = XCUIApplication()\n  }\n  func helper() {}\n}\n`);
    expect([xc.suites, xc.tests, xc.ui]).toEqual([["LoginUITests"], 1, true]);
    expect(scanSwift(`struct Model {\n  func testable() {}\n  func test() {}\n}\n`).tests).toBe(0);
  });
});

describe("targets", () => {
  it("takes the nearest directory named like a test target", () => {
    expect(targetOf("ios/AppTests/Sub/FooTests.swift", new Map())).toBe("AppTests");
    expect(targetOf("pkg/Tests/CoreTests/BarTests.swift", new Map())).toBe("CoreTests");
    expect(targetOf("ios/Specs/FooTests.swift", new Map([["ios/Specs", "AppSpecs"]]))).toBe("AppSpecs");
  });
});

// A repository with an app, a package and their tests, in a temporary directory.
const repo = () => {
  const dir = mkdtempSync(join(tmpdir(), "wb-sel-"));
  const git = (...args: Array<string>) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  const write = (files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
  };
  const commit = (message: string) => {
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", message);
    return git("rev-parse", "HEAD").trim();
  };
  git("init", "-q", "-b", "main");
  write({
    "app/project.yml": "name: App\n",
    "app/App/Price.swift": "struct Price { let cents: Int }\n",
    "app/App/Cart.swift": "struct Cart { var items: [Price] = [] }\n",
    "app/App/Checkout.swift": "struct Checkout { let cart: Cart }\n",
    "app/App/Profile.swift": "struct Profile { let name: String }\n",
    "app/App/Assets.xcassets/Contents.json": "{}\n",
    "app/AppTests/PriceTests.swift": "import Testing\n@testable import App\nstruct PriceTests {\n  @Test func zero() { #expect(Price(cents: 0).cents == 0) }\n}\n",
    "app/AppTests/CheckoutTests.swift":
      "import XCTest\n@testable import App\nfinal class CheckoutTests: XCTestCase {\n  func testTotal() { _ = Checkout(cart: Cart()) }\n  func testEmpty() {}\n}\n",
    "app/AppTests/ProfileTests.swift": "import Testing\n@testable import App\n@Test func profileName() { #expect(Profile(name: \"a\").name == \"a\") }\n",
    "app/AppTests/Fixtures/profile.json": "{}\n",
    "app/AppUITests/FlowTests.swift": "import XCTest\nfinal class FlowTests: XCTestCase {\n  func testFlow() { XCUIApplication().launch() }\n}\n",
    "pkg/Package.swift": "// swift-tools-version: 6.0\n",
    "pkg/Sources/Core/Clock.swift": "public struct Clock {}\n",
    "pkg/Tests/CoreTests/ClockTests.swift": "import Testing\nimport Core\n@Suite struct ClockTests {\n  @Test func ticks() { _ = Clock() }\n}\n",
    "README.md": "# app\n",
    ".github/workflows/ios.yml": "jobs: { test: { steps: [ { run: xcodebuild test } ] } }\n",
    ".github/workflows/site.yml": "jobs: { deploy: { steps: [ { run: npm run deploy } ] } }\n",
  });
  const base = commit("base");
  return { dir, git, write, commit, base, done: () => rmSync(dir, { recursive: true, force: true }) };
};

const run = (r: ReturnType<typeof repo>, base: string) => {
  const head = worktree(r.dir);
  return select(commitTree(r.dir, base), head, changedPaths(r.dir, base, true), defaultOptions);
};

describe("selection", () => {
  it("runs the tests a change reaches within two references, and UI tests on any app change", () => {
    const r = repo();
    try {
      r.write({ "app/App/Price.swift": "struct Price { let cents: Int; var euros: Int { cents / 100 } }\n" });
      const s = run(r, r.base);
      expect(s.all).toBe(false);
      // PriceTests names Price; CheckoutTests reaches it through Cart (two edges); ProfileTests does not.
      expect(s.ids).toEqual(["AppTests/CheckoutTests", "AppTests/PriceTests", "AppUITests/FlowTests"]);
      expect(s.why.get("app/AppTests/CheckoutTests.swift")).toBe("app/App/Price.swift");
      expect([s.selectedTests, s.totalTests]).toEqual([4, 6]);
      expect(xcodebuildArgs(s)).toEqual(["-only-testing:AppTests/CheckoutTests", "-only-testing:AppTests/PriceTests", "-only-testing:AppUITests/FlowTests"]);
    } finally {
      r.done();
    }
  });

  it("stops at the reference limit", () => {
    const r = repo();
    try {
      r.write({ "app/App/Price.swift": "struct Price { let cents: Int }\n// changed\n" });
      const s = select(commitTree(r.dir, r.base), worktree(r.dir), changedPaths(r.dir, r.base, true), { ...defaultOptions, depth: 1 });
      expect(s.ids).toEqual(["AppTests/PriceTests", "AppUITests/FlowTests"]);
    } finally {
      r.done();
    }
  });

  it("selects changed tests, fixtures' directory, and nothing for unrelated files", () => {
    const r = repo();
    try {
      r.write({ "pkg/Tests/CoreTests/ClockTests.swift": "import Testing\nimport Core\n@Suite struct ClockTests {\n  @Test func ticks() {}\n  @Test func tocks() {}\n}\n" });
      const s = run(r, r.base);
      expect(s.ids).toEqual(["CoreTests/ClockTests"]);
      expect(swiftFilter(s)).toBe("^CoreTests\\.ClockTests/");
      r.commit("tests");
      r.write({ "app/AppTests/Fixtures/profile.json": '{"a":1}\n', "README.md": "# changed\n", ".github/workflows/site.yml": "jobs: {}\n" });
      const fixtures = run(r, r.base);
      expect(fixtures.all).toBe(false);
      expect(fixtures.ids).toContain("AppTests/profileName()");
      expect(swiftFilter({ ...fixtures, ids: ["AppTests/profileName()"] })).toBe("^AppTests\\.profileName\\(");
    } finally {
      r.done();
    }
  });

  it("runs nothing but says so when no project file changed", () => {
    const r = repo();
    try {
      r.write({ "README.md": "# changed\n" });
      const s = run(r, r.base);
      expect([s.all, s.ids, s.reason]).toEqual([false, [], "no project or test file changed"]);
      expect(xcodebuildArgs(s)).toEqual(["-skip-testing:AppTests", "-skip-testing:AppUITests", "-skip-testing:CoreTests"]);
    } finally {
      r.done();
    }
  });

  it("runs everything for manifests, test workflows, shared resources and large changes", () => {
    const cases: Array<[Record<string, string>, RegExp]> = [
      [{ "pkg/Package.swift": "// swift-tools-version: 6.1\n" }, /Package\.swift changed/],
      [{ "app/project.yml": "name: App2\n" }, /project\.yml changed/],
      [{ "app/App/Assets.xcassets/Contents.json": '{"info":{}}\n' }, /a resource/],
      [Object.fromEntries(Array.from({ length: 41 }, (_, i) => [`app/App/Gen${i}.swift`, `struct Gen${i} {}\n`])), /41 files changed/],
    ];
    for (const [files, reason] of cases) {
      const r = repo();
      try {
        r.write(files);
        const s = run(r, r.base);
        expect(s.all).toBe(true);
        expect(s.reason).toMatch(reason);
        expect(xcodebuildArgs(s)).toEqual([]);
        expect(swiftFilter(s)).toBeNull();
      } finally {
        r.done();
      }
    }
    const r = repo();
    try {
      r.write({ ".github/workflows/ios.yml": "jobs: { test: { steps: [ { run: xcodebuild test -quiet } ] } }\n" });
      const head = worktree(r.dir);
      const s = select(commitTree(r.dir, r.base), head, changedPaths(r.dir, r.base, true), {
        ...defaultOptions,
        testWorkflows: new Set([".github/workflows/ios.yml"]),
      });
      expect(s.all).toBe(true);
    } finally {
      r.done();
    }
  });

  it("adds always-run suites and a seeded sample", () => {
    const r = repo();
    try {
      r.write({ "README.md": "# changed\n" });
      const head = worktree(r.dir);
      const base = commitTree(r.dir, r.base);
      const changed = changedPaths(r.dir, r.base, true);
      expect(select(base, head, changed, { ...defaultOptions, always: ["AppTests/CheckoutTests"] }).ids).toEqual(["AppTests/CheckoutTests"]);
      const all = select(base, head, changed, { ...defaultOptions, sample: 1, seed: "x" });
      expect(all.ids).toHaveLength(5);
      const a = select(base, head, changed, { ...defaultOptions, sample: 0.5, seed: "abc" }).ids;
      expect(select(base, head, changed, { ...defaultOptions, sample: 0.5, seed: "abc" }).ids).toEqual(a);
    } finally {
      r.done();
    }
  });

  it("compares a pull request's merge commit with its first parent", () => {
    const r = repo();
    try {
      r.git("checkout", "-qb", "feature");
      r.write({ "app/App/Profile.swift": "struct Profile { let name: String; let age: Int }\n" });
      r.commit("feature");
      r.git("checkout", "-q", "main");
      r.write({ "app/App/Cart.swift": "struct Cart { var items: [Price] = []; var note = \"\" }\n" });
      const mainTip = r.commit("main moves");
      r.git("-c", "user.name=t", "-c", "user.email=t@t", "merge", "-q", "--no-ff", "feature", "-m", "merge");
      const base = resolveBase(r.dir, null, { GITHUB_EVENT_NAME: "pull_request" });
      expect(base?.rev).toBe(mainTip);
      expect(changedPaths(r.dir, base!.rev, false)).toEqual(["app/App/Profile.swift"]);
    } finally {
      r.done();
    }
  });
});

describe("merged pull requests", () => {
  it.effect("reads squash and merge commit titles from a push event", () =>
    Effect.gen(function* () {
      const dir = mkdtempSync(join(tmpdir(), "wb-ev-"));
      try {
        const path = join(dir, "event.json");
        writeFileSync(path, JSON.stringify({ commits: [{ message: "feat: x (#12)\n\nbody (#99)" }, { message: "Merge pull request #13 from a/b" }, { message: "chore: no number" }] }));
        expect(yield* inReport(mergedOf(), { env: { GITHUB_EVENT_NAME: "push", GITHUB_EVENT_PATH: path } })).toEqual([12, 13]);
        expect(yield* inReport(mergedOf(), { env: { GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: path } })).toEqual([]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }),
  );
});

describe("tests --slow / --flaky / --failing", () => {
  const stat = { id: "AppTests/CartTests/testAdd()", jobs: 4, runs: 5, failures: 1, flakyJobs: 1, failedJobs: 0, medianMs: 12_300, maxMs: 20_000, lastAt: 1, lastResult: "Passed", lastPr: 42 };
  it("prints one line per test", () => {
    expect(formatTestStats("o/r", "slow", [stat])).toEqual(["o/r: slowest tests (median of the jobs that recorded them)", "", "AppTests/CartTests/testAdd()  12 s (max 20 s)  4 jobs"]);
    expect(formatTestStats("o/r", "flaky", [stat])[2]).toBe("AppTests/CartTests/testAdd()  1 of 4 jobs  last passed in PR #42");
    expect(formatTestStats("o/r", "failing", [])).toEqual(["o/r: no failing tests in the recent CI reports"]);
  });
});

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
    expect(sorted(schemeTargets(yml, read, "App").targets)).toEqual(["AppTests", "AppUITests", "CoreTests"]);
    expect(sorted(schemeTargets(yml, read, "Widget").targets)).toEqual(["WidgetTests"]);
    expect(sorted(schemeTargets(yml, read, "Planned").targets)).toEqual(["AppTests"]);
    expect(sorted(schemeTargets(yml, read).targets)).toEqual(["AppTests", "AppUITests", "WidgetTests"]);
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
  const scope = { targets: new Set(["AppTests", "AppUITests"]), packageTarget: (t: string) => t === "CoreTests" };

  it("leaves Swift package test targets to swift test", () => {
    expect(xcodebuildSelection(selection(["AppTests/CartTests", "CoreTests/InkTests"]), scope)).toEqual({ tests: "some", args: ["-only-testing:AppTests/CartTests"], reason: null });
    expect(xcodebuildSelection(selection(["CoreTests/InkTests"]), scope)).toEqual({ tests: "none", args: ["-skip-testing:AppTests", "-skip-testing:AppUITests"], reason: null });
    expect(swiftFilter(selection(["CoreTests/InkTests"]))).toBe("^CoreTests\\.InkTests/");
  });

  it("runs everything when a selected target is neither the scheme's nor a package's, or the scheme is unknown", () => {
    expect(xcodebuildSelection(selection(["StrayTests/X"]), scope)).toEqual({ tests: "all", args: [], reason: "StrayTests is not a test target of the scheme" });
    expect(xcodebuildSelection(selection(["AppTests/X"]), { targets: null, packageTarget: () => false }).tests).toBe("all");
  });

  it("tells package test directories from app ones by the nearest root", () => {
    const paths = ["ios/project.yml", "packages/core/Package.swift", "packages/core/Tests/CoreTests/InkTests.swift", "ios/AppTests/CartTests.swift"];
    const files = [
      { path: "packages/core/Tests/CoreTests/InkTests.swift", target: "CoreTests", suites: ["InkTests"], tests: 1, ui: false },
      { path: "ios/AppTests/CartTests.swift", target: "AppTests", suites: ["CartTests"], tests: 1, ui: false },
    ];
    const isPackage = packageTargets(paths, files);
    expect([isPackage("CoreTests"), isPackage("AppTests"), isPackage("Nothing")]).toEqual([true, false, false]);
  });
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
    expect(projectChange(spec(), spec({ appTests: "complete" }))).toEqual({ all: false, changed: ["AppTests"], tests: ["AppTests"] });
    expect(projectChange(spec(), spec({ widget: "2" }))).toEqual({ all: false, changed: ["Widget"], tests: ["AppTests", "AppUITests"] });
    expect(projectChange(spec(), spec({ settings: "5.10" }))).toEqual({ all: true, reason: "its settings changed" });
    expect(projectChange(spec(), "targets: [").all).toBe(true);
    expect(projectChange(spec(), spec().replace("  Tool:\n    type: tool\n", ""))).toEqual({ all: false, changed: ["Tool"], tests: [] });
  });

  it("selects those targets' tests in a pull request, and runs everything for anything else", () => {
    const r = repo();
    try {
      r.write({ "app/project.yml": spec() });
      const base = r.commit("spec");
      r.write({ "app/project.yml": spec({ appTests: "complete" }) });
      const s = run(r, base);
      expect([s.all, s.ids]).toEqual([false, ["AppTests/CheckoutTests", "AppTests/PriceTests", "AppTests/profileName()"]]);
      expect(s.why.get("app/AppTests/PriceTests.swift")).toBe("app/project.yml: AppTests changed");
      r.write({ "app/project.yml": spec({ appTests: "complete", settings: "5.10" }) });
      expect(run(r, base)).toMatchObject({ all: true, reason: "app/project.yml changed (its settings changed)" });
      r.write({ "app/project.yml": spec({ widget: "3" }) });
      expect(run(r, base).ids).toContain("AppUITests/FlowTests");
    } finally {
      r.done();
    }
  });
});
