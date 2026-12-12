import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestRun } from "@warmbuild/api/ci-report/ci-report";
import { plan } from "@warmbuild/testcache/plan";
import { testCacheOf } from "../../src/report-inputs.ts";
import { summarizeTests } from "../../src/test-summary.ts";
import { inReport } from "../report-harness.ts";
import { found, keyedFixture } from "./fixtures.ts";

interface BundleCases {
  readonly name: string;
  readonly cases: Array<{ name: string; result: string; repetitions?: Array<string> }>;
}

const recordsFixture = await keyedFixture();

const suiteOf = (bundle: BundleCases) => ({
  nodeType: "Test Suite",
  name: "Suite",
  children: bundle.cases.map((c) => ({
    nodeType: "Test Case",
    name: c.name,
    nodeIdentifier: `Suite/${c.name}`,
    result: c.result,
    durationInSeconds: 2,
    children: (c.repetitions ?? []).map((r) => ({
      nodeType: "Repetition",
      result: r,
      durationInSeconds: 1,
    })),
  })),
});

const xcresult = (bundles: Array<BundleCases>) =>
  summarizeTests({
    summary: {
      title: "Test",
      startTime: 100,
      finishTime: 200,
      passedTests: 0,
      failedTests: 0,
      skippedTests: 0,
    },
    tests: {
      testNodes: [
        {
          nodeType: "Test Plan",
          name: "App",
          children: bundles.map((b) => ({
            nodeType: "Unit test bundle",
            name: b.name,
            children: [suiteOf(b)],
          })),
        },
      ],
    },
  });

describe("test-result cache records", () => {
  const dir = mkdtempSync(join(tmpdir(), "wb-plan-"));
  const { targets } = recordsFixture;
  const write = (pl: ReturnType<typeof plan>) => {
    const f = join(dir, `plan-${Math.random()}.json`);
    writeFileSync(f, JSON.stringify(pl));
    return f;
  };

  it.effect(
    "records a target that ran whole and passed, never a failed, flaky or missing one",
    () =>
      Effect.gen(function* () {
        const pl = plan(targets, "", [], null, 50_000);
        const run: TestRun = xcresult([
          {
            name: "AppTests",
            cases: [
              { name: "testA()", result: "Passed" },
              { name: "testB()", result: "Skipped" },
            ],
          },
          {
            name: "AppUITests",
            cases: [{ name: "testLogin()", result: "Passed", repetitions: ["Failed", "Passed"] }],
          },
        ]);
        const tc = (yield* inReport(testCacheOf(write(pl), [run])))!;
        expect(tc.targets.map((t) => [t.target, t.status, t.tests])).toEqual([
          ["AppTests", "passed", 2],
          ["AppUITests", "failed", 1],
        ]);
        expect(
          (yield* inReport(
            testCacheOf(write(plan(targets, "", [], null, 500_000)), [run]),
          ))!.targets.map((t) => t.status),
        ).toEqual(["unread", "unread"]);
        const failed = xcresult([
          { name: "AppTests", cases: [{ name: "testA()", result: "Failed" }] },
        ]);
        expect((yield* inReport(testCacheOf(write(pl), [run, failed])))!.targets[0]!.status).toBe(
          "failed",
        );
      }),
  );

  it.effect("reports a reused target with the run it came from, and a partial one as partial", () =>
    Effect.gen(function* () {
      const reusedPlan = plan(
        targets,
        "-only-testing:AppTests/Suite",
        [found(targets[1]!.key, "AppUITests")],
        null,
        50_000,
      );
      const run = xcresult([{ name: "AppTests", cases: [{ name: "testA()", result: "Passed" }] }]);
      const tc = (yield* inReport(testCacheOf(write(reusedPlan), [run])))!;
      expect(tc.targets.map((t) => [t.target, t.status])).toEqual([["AppTests", "partial"]]);
      const all = plan(targets, "", [found(targets[1]!.key, "AppUITests")], null, 50_000);
      const reused = (yield* inReport(testCacheOf(write(all), [run])))!.targets[1]!;
      expect(reused).toMatchObject({
        status: "reused",
        tests: 40,
        durationMs: 600_000,
        from: { runId: "77", sha: "abcdef1234" },
      });
      expect(yield* inReport(testCacheOf(undefined, [run]))).toBeNull();
    }),
  );
});
