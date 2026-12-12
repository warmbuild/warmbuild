import { describe, expect, it } from "@effect/vitest";
import type { CiReport } from "@warmbuild/api/ci-report/ci-report";
import { findings } from "@warmbuild/api/findings/findings";
import { typecheckDiff, typecheckView } from "@warmbuild/api/ci-report/typecheck";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { finishTypecheck } from "@warmbuild/typecheck/collect";
import { typecheckAnnotations, typecheckMarkdown } from "@warmbuild/typecheck/summary";
import { summarizeBuild } from "../../src/build/summary.ts";
import { markdown } from "../../src/report-summary.ts";
import { writeFiles } from "./pull-request-repo.ts";
import { inReport, parsedLog } from "../report-harness.ts";
import { slf } from "../slf.ts";
import { SCREEN_HEAD } from "./fixtures.ts";

const LIST_SCREEN = "packages/ios/features/Sources/FeatureUs/ListScreen.swift";

const BODY_BASELINE_UNCHANGED_IN_EARLIER_PR = [
  { file: LIST_SCREEN, name: "getter for property 'body'", nth: 1, ms: 300, jobs: 3 },
];

const reportWith = (builds: CiReport["builds"], extra: Partial<CiReport> = {}): CiReport => ({
  version: 1,
  job: {
    workflow: "iOS",
    job: "app",
    runId: "1",
    runAttempt: 1,
    sha: "abc",
    ref: "refs/pull/7/merge",
    event: "pull_request",
    pr: 7,
    runner: "",
    xcode: "Xcode 27.2",
  },
  startedAt: 0,
  finishedAt: 600_000,
  cache: null,
  builds,
  tests: [],
  catalogs: [],
  cars: [],
  problems: [],
  ...extra,
});

const build = (
  typecheck: NonNullable<CiReport["builds"][number]["typecheck"]>,
): CiReport["builds"][number] => ({
  title: "Build",
  startedAt: 0,
  wallMs: 100_000,
  status: "complete",
  categories: {},
  rules: [],
  targets: [],
  slowTasks: [],
  cacheHits: 10,
  cacheMisses: 2,
  typecheck,
});

const workspace = () => {
  const repo = mkdtempSync(join(tmpdir(), "wb-ws-"));
  writeFiles(repo, { [LIST_SCREEN]: SCREEN_HEAD });
  return repo;
};

const writePlan = (repo: string) => {
  const plan = join(repo, "plan.json");
  writeFileSync(
    plan,
    JSON.stringify({
      version: 1,
      createdAt: 0,
      base: "b",
      thresholdMs: 100,
      warnMs: 1000,
      targets: ["FeatureUs"],
      files: {
        [LIST_SCREEN]: {
          ranges: [
            [11, 13],
            [18, 22],
          ],
          added: false,
        },
      },
      off: null,
      unmapped: [],
    }),
  );
  return plan;
};

const timedBuild = (repo: string) =>
  summarizeBuild(
    parsedLog(
      slf([
        {
          signature:
            "SwiftCompile normal arm64 Compiling\\ ListScreen.swift /x (in target 'FeatureUs' from project 'Features')",
          text: [
            `/tmp/warmbuild/src/${LIST_SCREEN}:19:23: warning: getter for property 'body' took 1520ms to type-check (limit: 100ms)`,
            `/tmp/warmbuild/src/${LIST_SCREEN}:4:23: warning: getter for property 'body' took 240ms to type-check (limit: 100ms)`,
            `${repo}/${LIST_SCREEN}:12:21: warning: getter for property 'total' took 150ms to type-check (limit: 100ms)`,
            "/Users/someone/elsewhere/Generated.swift:1:1: warning: global function 'g()' took 300ms to type-check (limit: 100ms)",
          ].join("\r"),
        },
      ]),
    ),
  );

describe("type-check report", () => {
  it.effect("marks entries in changed code, and keeps paths inside the checkout only", () =>
    Effect.gen(function* () {
      const repo = workspace();
      const plan = writePlan(repo);
      const raw = timedBuild(repo);
      const { builds, run, changed } = yield* inReport(finishTypecheck([raw], repo, plan));
      expect(changed).toEqual([LIST_SCREEN]);
      const byLine = Object.fromEntries(
        builds[0]!.typecheck!.map((e) => [`${e.file}:${e.line}`, e]),
      );
      expect(byLine[`${LIST_SCREEN}:19`]).toMatchObject({ changed: true, added: false, nth: 1 });
      expect(byLine[`${LIST_SCREEN}:4`]).toMatchObject({ changed: false, nth: 0 });
      expect(byLine[`${LIST_SCREEN}:12`]).toMatchObject({ changed: true, added: true });
      expect(byLine["Generated.swift:1"]).toMatchObject({ changed: false });
      expect(run).toEqual({
        thresholdMs: 100,
        warnMs: 1000,
        targets: ["FeatureUs"],
        off: null,
        base: "b",
      });

      const report = reportWith(builds, { typecheck: run });
      const diff = typecheckDiff(report, BODY_BASELINE_UNCHANGED_IN_EARLIER_PR);
      expect(diff.addedMs).toBe(1220 + 150);
      expect(diff.unknown).toBe(0);
      const md = typecheckMarkdown(report, BODY_BASELINE_UNCHANGED_IN_EARLIER_PR);
      expect(md).toContain("This pull request added about **1.4 s** of type-checking");
      expect(md).toContain(
        "`packages/ios/features/Sources/FeatureUs/ListScreen.swift:19` getter for property 'body', 1.5 s (+1.2 s against the base branch)",
      );
      expect(md).toMatch(
        /\| `packages\/ios\/features\/Sources\/FeatureUs\/ListScreen.swift:19` \| getter for property 'body' \| 1.5 s \| 300 ms \| changed, :warning: slow \|/,
      );
      expect(markdown(report, [], { typecheckBaselines: [] })).toContain("#### Type-checking");
      expect(typecheckMarkdown(report, null)).toContain("1 changed function has no earlier time");
      expect(typecheckAnnotations(report)).toEqual([
        "::warning file=packages/ios/features/Sources/FeatureUs/ListScreen.swift,line=19,title=Slow type-check::getter for property 'body' takes 1.5 s to type-check. Long expressions, literals without types and big result-builder bodies are the usual cause; add types or split it.",
      ]);
    }),
  );

  it("reports where the compiler gave up, without any timing", () => {
    const report = reportWith([
      build([
        {
          file: LIST_SCREEN,
          line: 104,
          column: 15,
          kind: "error",
          name: "",
          ms: 0,
          target: "FeatureUs",
        },
      ]),
    ]);
    expect(typecheckMarkdown(report, null)).toContain(
      ":x: `packages/ios/features/Sources/FeatureUs/ListScreen.swift:104` (FeatureUs): the compiler gave up",
    );
    expect(typecheckAnnotations(report)[0]).toMatch(
      /^::error file=packages\/ios\/features\/Sources\/FeatureUs\/ListScreen.swift,line=104,col=15,title=Type-check gave up::/,
    );
    const f = findings([report]).find((x) => x.kind === "typecheck-errors");
    expect(f?.items).toEqual([
      { name: "packages/ios/features/Sources/FeatureUs/ListScreen.swift:104", value: "PR #7" },
    ]);
  });

  it("finds the slowest functions over recent jobs and the times to compare changes with", () => {
    const e = (ms: number, changed: boolean) => ({
      file: "A.swift",
      line: 10,
      column: 3,
      kind: "function" as const,
      name: "getter for property 'body'",
      ms,
      target: "App",
      nth: 0,
      changed,
    });
    const reports = [
      reportWith([build([e(2000, true)])]),
      reportWith([build([e(800, false)])]),
      reportWith([build([e(900, false)])]),
    ];
    const view = typecheckView(reports)!;
    expect(view.slowest[0]).toMatchObject({ ms: 900, maxMs: 2000, jobs: 3 });
    expect(view.baselines).toEqual([
      { file: "A.swift", name: "getter for property 'body'", nth: 0, ms: 850, jobs: 2 },
    ]);
    expect(findings(reports).find((f) => f.kind === "slow-typecheck")?.items[0]).toEqual({
      name: "A.swift:10 getter for property 'body'",
      value: "0.9 s (median of 3)",
    });
  });
});
