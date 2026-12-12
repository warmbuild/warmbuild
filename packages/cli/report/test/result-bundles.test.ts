import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { scanCatalogs } from "@warmbuild/xcode/catalogs";
import { summarizeTests } from "../src/test-summary.ts";
import { fixtureWorkspace, xcresult } from "./collected-report.ts";
import { inReport } from "./report-harness.ts";

describe("result bundles", () => {
  it("finds the Simulator wait, the teardown and a test that passed on retry", () => {
    const run = summarizeTests(xcresult("FixtureAppTests"));
    expect(run.destination).toBe("iPhone 17 Pro, iOS Simulator 26.5");
    expect(run.waitMs).toBeGreaterThan(40_000);
    expect(run.afterMs).toBeGreaterThan(60_000);
    expect(run.testMs).toBeLessThan(10_000);
    expect(run.flaky).toBe(1);
    expect(run.cases[0]).toMatchObject({
      id: "FixtureAppTests/CatalogTests/testPassesOnRetry",
      runs: 2,
      failures: 1,
      result: "Passed",
    });
    expect(run.cases.find((c) => c.id.endsWith("testLargeSampleIsSlow"))!.ms).toBeGreaterThan(1900);
  });

  it("reads macOS test runs too", () => {
    const run = summarizeTests(xcresult("FixtureTests"));
    expect([run.passed, run.failed, run.flaky, run.total]).toEqual([2, 0, 0, 2]);
    expect(run.waitMs).toBeLessThan(5_000);
  });
});

describe("asset catalogs", () => {
  it.effect("counts vector images with Preserve Vector Data", () =>
    Effect.gen(function* () {
      const [catalog] = yield* inReport(scanCatalogs(fixtureWorkspace));
      expect(catalog).toMatchObject({
        path: "App/Assets.xcassets",
        images: 12,
        svg: 12,
        pdf: 0,
        vectorPreserved: 12,
      });
    }),
  );
});
