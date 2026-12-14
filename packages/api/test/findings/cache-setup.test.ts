import { describe, expect, it } from "@effect/vitest";
import type { CacheabilityReason } from "../../src/ci-report/cacheability.ts";
import type { BuildLog } from "../../src/ci-report/ci-report.ts";
import { uncacheable } from "../../src/findings/cache-setup.ts";
import { build, report, target } from "./reports.ts";

const reason = (targetName: string, what: string, tasks: number): CacheabilityReason => ({
  kind: "setting",
  target: targetName,
  what,
  fix: `Fix ${what}.`,
  message: what,
  tasks,
});

const compile = { tasks: 1, taskMs: 100_000, wallMs: 50_000, soleMs: 0, shareMs: 50_000 };

const uncacheableBuild = (): BuildLog =>
  build({
    categories: { compile },
    targets: [
      target("RNPod", 40_000, { hits: 0, misses: 20 }),
      target("App", 0, { hits: 30, misses: 0 }),
    ],
    cacheability: {
      cacheable: 30,
      uncacheable: 20,
      targets: [{ target: "RNPod", cacheable: 0, uncacheable: 20 }],
      reasons: [
        reason("RNPod", "SWIFT_ENABLE_EXPLICIT_MODULES = NO", 12),
        ...["A", "B", "C", "D", "E"].map((name) => reason(name, "C_COMPILER_LAUNCHER", 2)),
      ],
    },
  });

const scriptBuild = (): BuildLog =>
  build({
    targets: [target("Gen", 1_000, { hits: 0, misses: 3 })],
    cacheability: {
      cacheable: 100,
      uncacheable: 0,
      targets: [],
      reasons: [],
      scriptTargets: ["Gen"],
    },
  });

describe("uncacheable", () => {
  it("names the reasons Xcode gave and the time the uncached tasks cost", () => {
    const [finding] = uncacheable([report({ builds: [uncacheableBuild()] })]);
    expect(finding).toMatchInlineSnapshot(`
      {
        "detail": "In the newest job, 20 of 50 compile tasks ran without the compilation cache, for 2 reasons Xcode named.",
        "fix": "Fix SWIFT_ENABLE_EXPLICIT_MODULES = NO.",
        "items": [
          {
            "name": "SWIFT_ENABLE_EXPLICIT_MODULES = NO",
            "value": "12 tasks in RNPod: Fix SWIFT_ENABLE_EXPLICIT_MODULES = NO.",
          },
          {
            "name": "C_COMPILER_LAUNCHER",
            "value": "10 tasks in A, B, C, D and 1 more: Fix C_COMPILER_LAUNCHER.",
          },
        ],
        "kind": "uncacheable",
        "saveMs": 12000,
        "title": "40% of compile tasks can't use the cache",
      }
    `);
  });

  it("points at targets that miss after a Run Script phase in most jobs", () => {
    const reports = Array.from({ length: 4 }, () => report({ builds: [scriptBuild()] }));
    const [finding] = uncacheable(reports);
    expect(finding).toMatchInlineSnapshot(`
      {
        "detail": "These targets recompile on almost every build although the rest of it comes from the cache, and a Run Script phase of theirs runs first.",
        "fix": "See each target.",
        "items": [
          {
            "name": "Gen: likely a script-generated input",
            "value": "misses in 4 of the last 4 jobs after its Run Script phase, while the rest of the build hits. If the script writes a source file (a build number, a date, generated code) on every build, write it only when its content changes.",
          },
        ],
        "kind": "uncacheable",
        "saveMs": null,
        "title": "1 target miss after a Run Script phase",
      }
    `);
  });

  it("says nothing when almost every task can use the cache", () => {
    const fewScripts = [report({ builds: [scriptBuild()] })];
    expect(uncacheable(fewScripts)).toEqual([]);
    expect(uncacheable([report({ builds: [build()] })])).toEqual([]);
  });
});
