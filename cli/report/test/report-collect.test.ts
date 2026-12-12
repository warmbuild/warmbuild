import type { CiReport } from "@warmbuild/api/ci-report/ci-report";
import { timeSplit } from "@warmbuild/api/findings/findings";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { fit } from "../src/report-fit.ts";
import { markdown } from "../src/report-summary.ts";
import { collected } from "./collected-report.ts";

const UPLOAD_LIMIT_BYTES = 256 * 1024;

const withPlannedCompile = (base: CiReport, hits: number, misses: number): CiReport => {
  const compile = { tasks: 60, taskMs: 100_000, wallMs: 50_000, soleMs: 30_000, shareMs: 40_000 };
  return {
    ...base,
    builds: [
      {
        ...base.builds[0]!,
        cacheHits: hits,
        cacheMisses: misses,
        categories: { ...base.builds[0]!.categories, compile },
        rules: [
          { rule: "SwiftDriver", tasks: 10, taskMs: 40_000 },
          { rule: "ScanDependencies", tasks: 40, taskMs: 35_000 },
          { rule: "SwiftCompile", tasks: 10, taskMs: 25_000 },
        ],
      },
    ],
  };
};

describe("collect", () => {
  it.effect("assembles a report from DerivedData below the roots", () =>
    Effect.gen(function* () {
      const r = yield* collected();
      expect(r.builds.map((b) => b.title)).toEqual([
        "Building project Fixture with scheme Fixture",
        "Testing project Fixture with scheme FixtureTests",
        "Testing project Fixture with scheme FixtureAppTests",
      ]);
      expect(r.tests.map((t) => t.title).sort()).toEqual([
        "Test - FixtureAppTests",
        "Test - FixtureTests",
      ]);
      expect(r.catalogs[0]!.vectorPreserved).toBe(12);
      expect(r.job).toMatchObject({
        pr: 7,
        job: "app",
        runId: "99",
        xcode: "Xcode 26.6 Build version 17F00",
      });
      expect(r.problems).toEqual([]);
    }),
  );

  it.effect("skips the result bundles that do not fit the budget and says so", () =>
    Effect.gen(function* () {
      const r = yield* collected(0);
      expect(r.tests).toEqual([]);
      expect(r.builds.map((b) => b.title)).toEqual([
        "Testing project Fixture with scheme FixtureTests",
        "Testing project Fixture with scheme FixtureAppTests",
      ]);
      expect(r.problems).toHaveLength(3);
      for (const p of r.problems) {
        expect(p).toMatch(
          /: test results skipped: xcresulttool slow \(budget 0 s; raise it with report-budget\)$/,
        );
      }
    }),
  );

  it.effect("puts every minute of the job somewhere", () =>
    Effect.gen(function* () {
      const r = yield* collected();
      const split = timeSplit(r);
      const total = Object.values(split).reduce((a, b) => a + b, 0);
      expect(split.waiting).toBeGreaterThan(100_000);
      expect(Math.abs(total - (r.finishedAt - r.startedAt))).toBeLessThan(1000);
    }),
  );

  it.effect("writes a summary with findings", () =>
    Effect.gen(function* () {
      const text = markdown(yield* collected());
      expect(text).toContain("Where this job's minutes went");
      expect(text).toContain("Tests wait");
      expect(text).toContain("flaky test");
      expect(text).toContain("FixtureAppTests/CatalogTests/testPassesOnRetry");
    }),
  );

  it.effect("says how much of Compile is planning when the build came from the cache", () =>
    Effect.gen(function* () {
      const base = yield* collected();
      expect(markdown(withPlannedCompile(base, 990, 10))).toContain(
        "About 30 s of the 40 s under Compile is Xcode",
      );
      expect(markdown(withPlannedCompile(base, 100, 900))).not.toContain("under Compile");
    }),
  );

  it.effect("drops detail until a report fits the upload limit", () =>
    Effect.gen(function* () {
      const r = yield* collected();
      const huge: CiReport = {
        ...r,
        tests: r.tests.map((t) => ({
          ...t,
          cases: Array.from({ length: 60 }, (_, i) => ({
            ...t.cases[0]!,
            id: `${"x".repeat(250)}${i}`,
          })),
        })),
      };
      const many: CiReport = {
        ...huge,
        builds: Array.from({ length: 20 }, () => r.builds[0]!),
        tests: Array.from({ length: 20 }, () => huge.tests[0]!),
      };
      expect(Buffer.byteLength(JSON.stringify(fit(many)))).toBeLessThanOrEqual(UPLOAD_LIMIT_BYTES);
    }),
  );
});
