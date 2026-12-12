import type { CiReport } from "@warmbuild/api/ci-report/ci-report";
import { findings } from "@warmbuild/api/findings/findings";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { collected } from "./collected-report.ts";

const report = (overrides: Partial<CiReport> = {}) =>
  Effect.map(collected(), (r): CiReport => ({ ...r, ...overrides }));

const smallMissingTarget = (name: string) => ({
  name,
  tasks: 12,
  taskMs: 4_000,
  compileMs: 4_000,
  cacheHits: 0,
  cacheMisses: 12,
});

describe("findings", () => {
  it.effect("estimates the saving from vector images by their share of the catalog", () =>
    Effect.gen(function* () {
      const base = yield* report();
      const withAssets: CiReport = {
        ...base,
        builds: base.builds.map((b) => ({
          ...b,
          categories: {
            ...b.categories,
            assets: {
              tasks: 2,
              taskMs: 300_000,
              wallMs: 120_000,
              soleMs: 100_000,
              shareMs: 110_000,
            },
          },
        })),
        catalogs: [
          {
            path: "App/Assets.xcassets",
            images: 250,
            svg: 195,
            pdf: 0,
            vectorPreserved: 195,
            bytes: 4e6,
          },
        ],
        cars: [{ product: "App.app", bytes: 31.6e6 }],
      };
      const f = findings([withAssets]).find((x) => x.kind === "assets")!;
      expect(f.title).toContain("195 vector images");
      expect(f.saveMs).toBe(Math.round(base.builds.length * 100_000 * (195 / 250)));
      expect(f.detail).toContain("31.6 MB");
    }),
  );

  it.effect("flags targets that keep missing in otherwise warm builds", () =>
    Effect.gen(function* () {
      const base = yield* report();
      const b = base.builds[0]!;
      const missing: CiReport = {
        ...base,
        builds: [
          {
            ...b,
            cacheHits: 500,
            cacheMisses: 40,
            targets: [
              ...b.targets,
              {
                name: "Generated",
                tasks: 40,
                taskMs: 90_000,
                compileMs: 90_000,
                cacheHits: 0,
                cacheMisses: 40,
              },
            ],
          },
        ],
      };
      const f = findings([missing, missing, missing]).find((x) => x.kind === "cache-misses")!;
      expect(f.items[0]!.name).toBe("Generated");
      expect(f.saveMs).toBeGreaterThan(10_000);
    }),
  );

  it.effect("says when the compiler crashed instead of reporting an error", () =>
    Effect.gen(function* () {
      const base = yield* report();
      const crash = { file: "Sources/Bar.swift", line: 391, target: "Kit", hidesDiagnostic: true };
      const crashed = (hidesDiagnostic: boolean): CiReport => ({
        ...base,
        builds: [{ ...base.builds[0]!, compilerCrashes: [{ ...crash, hidesDiagnostic }] }],
      });
      const hidden = findings([crashed(true)]).find((x) => x.kind === "compiler-crash")!;
      expect(hidden.title).toBe("The Swift compiler crashed instead of printing 1 diagnostic");
      expect(hidden.fix).toContain("env -u XCODE_XCCONFIG_FILE");
      expect(hidden.items).toEqual([{ name: "Sources/Bar.swift:391", value: "in Kit" }]);
      const plain = findings([crashed(false)]).find((x) => x.kind === "compiler-crash")!;
      expect(plain.title).toBe("The Swift compiler crashed in 1 place");
      expect(findings([base, crashed(true)]).some((x) => x.kind === "compiler-crash")).toBe(false);
    }),
  );

  it.effect("adds up small targets that miss build after build, and ignores one build", () =>
    Effect.gen(function* () {
      const base = yield* report();
      const b = base.builds[0]!;
      const compileAsWallTime = {
        tasks: 100,
        taskMs: 60_000,
        wallMs: 60_000,
        soleMs: 60_000,
        shareMs: 60_000,
      };
      const small = ["Secrets", "Account", "Images", "NewsBlur"].map(smallMissingTarget);
      const missing: CiReport = {
        ...base,
        builds: [
          {
            ...b,
            categories: { ...b.categories, compile: compileAsWallTime },
            cacheHits: 500,
            cacheMisses: 48,
            targets: small,
          },
        ],
      };
      expect(findings([missing]).find((x) => x.kind === "cache-misses")).toBeUndefined();
      const f = findings([missing, missing, missing]).find((x) => x.kind === "cache-misses")!;
      expect(f.items.map((item) => item.name).sort()).toEqual(small.map((t) => t.name).sort());
      expect(f.saveMs).toBe(16_000);
      expect(f.fix).toContain("scheme pre-action");
    }),
  );

  it.effect("finds nothing to fix in a fast, clean job", () =>
    Effect.gen(function* () {
      const clean: CiReport = {
        ...(yield* report()),
        tests: [],
        catalogs: [],
        cars: [],
        builds: [],
      };
      expect(findings([clean])).toEqual([]);
    }),
  );
});
