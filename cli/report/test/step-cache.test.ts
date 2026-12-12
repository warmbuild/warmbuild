import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Result, Schema } from "effect";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TestResult } from "@warmbuild/api";
import { stepCacheOf, withSteps } from "../src/report-inputs.ts";
import {
  type DumpPackage,
  DumpedPackage,
  hasRemoteDependencies,
  localDependencies,
  relativeInside,
  type StepKeyRequest,
  stepKey,
  stepKeyOf,
  type StepMaterial,
} from "@warmbuild/testcache/step-key";
import { recorded, stepMarkdown, stepNote, stepPlan } from "@warmbuild/testcache/step-plan";
import { splitPaths } from "@warmbuild/testcache/step-command";

const write = (root: string, file: string, text: string) => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
};

// A checkout with an app package that depends on a local Core package and nothing remote.
const checkout = () => {
  const root = mkdtempSync(join(tmpdir(), "wb-step-"));
  execFileSync("git", ["init", "-q", root]);
  write(root, ".gitignore", ".build/\n");
  write(root, "Packages/App/Package.swift", "// app manifest");
  write(root, "Packages/App/Sources/App/App.swift", "let app = 1");
  write(root, "Packages/App/Tests/AppTests/AppTests.swift", "func testApp() {}");
  write(root, "Packages/Core/Package.swift", "// core manifest");
  write(root, "Packages/Core/Sources/Core/Core.swift", "let core = 1");
  write(root, "README.md", "not an input");
  return root;
};

const dumpOf = (dependencies: unknown): string => JSON.stringify({ name: "x", dependencies });

// swift package dump-package, answered from a table: the app depends on ../Core.
const fakeDump =
  (root: string, overrides: Record<string, string | undefined> = {}): DumpPackage =>
  (directory) => {
    if (directory in overrides) return Effect.succeed(overrides[directory]);
    if (directory === join(root, "Packages/App")) {
      return Effect.succeed(dumpOf([{ fileSystem: [{ identity: "core", path: "../Core" }] }]));
    }
    return Effect.succeed(dumpOf([]));
  };

const requestFor = (root: string, overrides: Partial<StepKeyRequest> = {}): StepKeyRequest => ({
  name: "App package tests",
  command: "swift test --package-path Packages/App",
  toolchain: "Xcode 27.2 Build version 27B52 | Swift 6.3",
  destination: "host:macos:25A1:arm64",
  extra: "",
  workspace: root,
  packagePath: "Packages/App",
  paths: [],
  ...overrides,
});

const keyIn = (request: StepKeyRequest, dump: DumpPackage) =>
  Effect.runPromise(
    Effect.result(stepKeyOf(request, dump)).pipe(Effect.provide(NodeServices.layer)),
  );

const keyText = async (request: StepKeyRequest, dump: DumpPackage) => {
  const result = await keyIn(request, dump);
  if (Result.isFailure(result)) throw new Error(result.failure.message);
  return result.success.key;
};

const failureOf = async (request: StepKeyRequest, dump: DumpPackage) => {
  const result = await keyIn(request, dump);
  return Result.isFailure(result) ? result.failure.message : "no failure";
};

describe("step keys", () => {
  const material: StepMaterial = {
    name: "Core tests",
    command: "swift test",
    toolchain: "Xcode 27.2",
    destination: "host:macos:25A1:arm64",
    extra: "",
    packages: ["Packages/Core"],
    files: [["Packages/Core/Package.swift", "-abc"]],
  };

  it("change with every part of what the step reads", () => {
    const key = stepKey(material);
    expect(stepKey({ ...material })).toBe(key);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    const changed: ReadonlyArray<Partial<StepMaterial>> = [
      { name: "Core build" },
      { command: "swift test --parallel" },
      { toolchain: "Xcode 27.3" },
      { destination: "host:macos:25B1:arm64" },
      { extra: "fixtures v2" },
      { files: [["Packages/Core/Package.swift", "xabc"]] },
    ];
    for (const change of changed) expect(stepKey({ ...material, ...change })).not.toBe(key);
  });

  it("read local and remote dependencies from dump-package", () => {
    const dumped = Schema.decodeUnknownSync(DumpedPackage)({
      dependencies: [
        { fileSystem: [{ identity: "core", path: "/repo/Packages/Core" }] },
        { sourceControl: [{ identity: "swift-log" }] },
      ],
    });
    expect(localDependencies(dumped)).toEqual(["/repo/Packages/Core"]);
    expect(hasRemoteDependencies(dumped)).toBe(true);
    expect(hasRemoteDependencies({ dependencies: [{ fileSystem: [] }] })).toBe(false);
    expect(hasRemoteDependencies({})).toBe(false);
  });

  it("keep paths inside the checkout only", () => {
    expect(relativeInside("/repo", "/repo/Packages/App")).toBe("Packages/App");
    expect(relativeInside("/repo", "Packages/App")).toBe("Packages/App");
    expect(relativeInside("/repo", "/repo")).toBe("");
    expect(relativeInside("/repo", "/elsewhere/Core")).toBeUndefined();
    expect(relativeInside("/repo", "../Core")).toBeUndefined();
  });

  it("splits paths given on lines or with spaces", () => {
    expect(splitPaths("App.xcworkspace\n  scripts/ci.sh  Fixtures\n")).toEqual([
      "App.xcworkspace",
      "scripts/ci.sh",
      "Fixtures",
    ]);
  });

  it("hash the package and its local dependencies, nothing ignored or outside", async () => {
    const root = checkout();
    const dump = fakeDump(root);
    const key = await keyText(requestFor(root), dump);
    expect(await keyText(requestFor(root), dump)).toBe(key);

    write(root, "README.md", "still not an input");
    write(root, "Packages/App/.build/debug/App.o", "build output");
    expect(await keyText(requestFor(root), dump)).toBe(key);

    write(root, "Packages/Core/Sources/Core/Core.swift", "let core = 2");
    const afterCore = await keyText(requestFor(root), dump);
    expect(afterCore).not.toBe(key);

    write(root, "Packages/App/Tests/AppTests/More.swift", "func testMore() {}");
    expect(await keyText(requestFor(root), dump)).not.toBe(afterCore);
  });

  it("add the listed paths, and key a step that names only paths", async () => {
    const root = checkout();
    const dump = fakeDump(root);
    const key = await keyText(requestFor(root), dump);
    const withReadme = await keyText(requestFor(root, { paths: ["README.md"] }), dump);
    expect(withReadme).not.toBe(key);
    const pathsOnly = requestFor(root, { packagePath: undefined, paths: ["Packages/Core"] });
    expect(await keyText(pathsOnly, dump)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("are not computed, so the step runs, when an input cannot be read", async () => {
    const root = checkout();
    const appDirectory = join(root, "Packages/App");
    const noSwift = fakeDump(root, { [appDirectory]: undefined });
    expect(await failureOf(requestFor(root), noSwift)).toMatch(/could not read the manifest/);

    const remote = dumpOf([{ sourceControl: [{ identity: "swift-log" }] }]);
    const unpinned = fakeDump(root, { [appDirectory]: remote });
    expect(await failureOf(requestFor(root), unpinned)).toMatch(/without a Package\.resolved/);
    write(root, "Packages/App/Package.resolved", "{}");
    expect(await keyText(requestFor(root), unpinned)).toMatch(/^[0-9a-f]{64}$/);

    const outside = fakeDump(root, {
      [appDirectory]: dumpOf([{ fileSystem: [{ path: "/elsewhere/Core" }] }]),
    });
    expect(await failureOf(requestFor(root), outside)).toMatch(/outside the checkout/);

    const dump = fakeDump(root);
    expect(await failureOf(requestFor(root, { toolchain: " " }), dump)).toMatch(/version/);
    const nothing = requestFor(root, { packagePath: undefined, paths: [] });
    expect(await failureOf(nothing, dump)).toMatch(/no package and no paths/);
    const notGit = mkdtempSync(join(tmpdir(), "wb-step-nogit-"));
    write(notGit, "Package.swift", "// manifest");
    const notGitRequest = requestFor(notGit, { packagePath: "." });
    expect(await failureOf(notGitRequest, fakeDump(notGit))).toMatch(/git/);
  });
});

const pass = (key: string): TestResult => ({
  key,
  target: "App package tests",
  runId: "4242",
  runAttempt: 1,
  sha: "abcdef1234567",
  ref: "refs/heads/main",
  at: 1_000,
  tests: 0,
  durationMs: 312_000,
});

const KEY = "a".repeat(64);

describe("step plans", () => {
  const base = { name: "App package tests", key: KEY, now: 5_000 };

  it("skip a step whose key passed before, and say from which run", () => {
    const skipped = stepPlan({ ...base, found: [pass(KEY)], off: null });
    expect(skipped.reused?.runId).toBe("4242");
    expect(stepNote(skipped)).toBe(
      "App package tests: skipped: its inputs (key aaaaaaa) passed in run 4242 " +
        "(commit abcdef1, 312 s)",
    );
    expect(stepMarkdown(skipped, "acme/app")).toContain(
      "[4242](https://github.com/acme/app/actions/runs/4242)",
    );
  });

  it("run a step without an earlier pass, or when the cache is off", () => {
    const fresh = stepPlan({ ...base, found: [pass("b".repeat(64))], off: null });
    expect(fresh.reused).toBeNull();
    expect(stepNote(fresh)).toMatch(/runs \(no earlier pass/);
    const off = stepPlan({ ...base, found: [pass(KEY)], off: "cache-steps is false" });
    expect(off.reused).toBeNull();
    expect(stepNote(off)).toMatch(/runs \(cache-steps is false/);
  });

  it("record how the step ended", () => {
    const fresh = stepPlan({ ...base, found: [], off: null });
    expect(recorded(fresh, 0, 1_234.4)).toMatchObject({ status: "passed", durationMs: 1_234 });
    expect(recorded(fresh, 1, 10).status).toBe("failed");
  });

  it("reach the CI report as test-cache entries beside the test targets", async () => {
    const directory = mkdtempSync(join(tmpdir(), "wb-steps-"));
    const built = stepPlan({ ...base, name: "Build", found: [], off: null });
    const passed = recorded(built, 0, 90);
    const reused = stepPlan({ ...base, name: "Tests", now: 6_000, found: [pass(KEY)], off: null });
    const stopped = stepPlan({ ...base, name: "Lint", now: 7_000, found: [], off: null });
    writeFileSync(join(directory, "1.json"), JSON.stringify(passed));
    writeFileSync(join(directory, "2.json"), JSON.stringify(reused));
    writeFileSync(join(directory, "3.json"), JSON.stringify(stopped));
    writeFileSync(join(directory, "4.json"), "not json");
    const steps = await Effect.runPromise(
      stepCacheOf(directory).pipe(Effect.provide(NodeServices.layer)),
    );
    expect(steps.map((step) => [step.target, step.configuration, step.status])).toEqual([
      ["Build", "step", "passed"],
      ["Tests", "step", "reused"],
      ["Lint", "step", "unread"],
    ]);
    expect(steps[1]).toMatchObject({ durationMs: 312_000, from: { runId: "4242" } });
    expect(withSteps(null, [])).toBeNull();
    expect(withSteps(null, steps)).toMatchObject({ off: null, targets: steps });
    const tests = { off: "asked", targets: [] };
    expect(withSteps(tests, steps)?.off).toBe("asked");
    const none = await Effect.runPromise(
      stepCacheOf(undefined).pipe(Effect.provide(NodeServices.layer)),
    );
    expect(none).toEqual([]);
  });
});
