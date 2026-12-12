import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { ConfigProvider, Effect, Layer } from "effect";
import { changedPaths, commitTree, worktree } from "@warmbuild/selection/git/git";
import { defaultOptions, select } from "@warmbuild/selection/select";

const REPO_FILES: Record<string, string> = {
  "app/project.yml": "name: App\n",
  "app/App/Price.swift": "struct Price { let cents: Int }\n",
  "app/App/Cart.swift": "struct Cart { var items: [Price] = [] }\n",
  "app/App/Checkout.swift": "struct Checkout { let cart: Cart }\n",
  "app/App/Profile.swift": "struct Profile { let name: String }\n",
  "app/App/Assets.xcassets/Contents.json": "{}\n",
  "app/AppTests/PriceTests.swift":
    "import Testing\n@testable import App\nstruct PriceTests {\n  @Test func zero() { #expect(Price(cents: 0).cents == 0) }\n}\n",
  "app/AppTests/CheckoutTests.swift":
    "import XCTest\n@testable import App\nfinal class CheckoutTests: XCTestCase {\n  func testTotal() { _ = Checkout(cart: Cart()) }\n  func testEmpty() {}\n}\n",
  "app/AppTests/ProfileTests.swift":
    'import Testing\n@testable import App\n@Test func profileName() { #expect(Profile(name: "a").name == "a") }\n',
  "app/AppTests/Fixtures/profile.json": "{}\n",
  "app/AppUITests/FlowTests.swift":
    "import XCTest\nfinal class FlowTests: XCTestCase {\n  func testFlow() { XCUIApplication().launch() }\n}\n",
  "pkg/Package.swift": "// swift-tools-version: 6.0\n",
  "pkg/Sources/Core/Clock.swift": "public struct Clock {}\n",
  "pkg/Tests/CoreTests/ClockTests.swift":
    "import Testing\nimport Core\n@Suite struct ClockTests {\n  @Test func ticks() { _ = Clock() }\n}\n",
  "README.md": "# app\n",
  ".github/workflows/ios.yml": "jobs: { test: { steps: [ { run: xcodebuild test } ] } }\n",
  ".github/workflows/site.yml": "jobs: { deploy: { steps: [ { run: npm run deploy } ] } }\n",
};

export const repo = () => {
  const dir = mkdtempSync(join(tmpdir(), "wb-sel-"));
  const git = (...args: Array<string>) =>
    execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" });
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
  write(REPO_FILES);
  const base = commit("base");
  return {
    dir,
    git,
    write,
    commit,
    base,
    done: () => rmSync(dir, { recursive: true, force: true }),
  };
};

export type Repo = ReturnType<typeof repo>;

export const services = (variables: Record<string, string> = {}) =>
  Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnvRecord(variables)));

export const inRepo = <A, E>(
  body: (r: Repo) => Effect.Effect<A, E, NodeServices.NodeServices>,
  variables: Record<string, string> = {},
) =>
  Effect.acquireUseRelease(Effect.sync(repo), body, (r) => Effect.sync(r.done)).pipe(
    Effect.provide(services(variables)),
  );

export const trees = (r: Repo, base: string) =>
  Effect.gen(function* () {
    return {
      head: yield* worktree(r.dir),
      base: yield* commitTree(r.dir, base),
      changed: yield* changedPaths(r.dir, base, true),
    };
  });

export const run = (r: Repo, base: string) =>
  Effect.map(trees(r, base), (t) => select(t.base, t.head, t.changed, defaultOptions));
