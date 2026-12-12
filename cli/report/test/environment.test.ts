import { describe, expect, it } from "@effect/vitest";
import type { CiReport } from "@warmbuild/api/ci-report/ci-report";
import {
  environmentChanges,
  environmentOf,
  environmentView,
  seenOf,
} from "@warmbuild/api/ci-report/environment";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { environmentNotice, markdown } from "../src/report-summary.ts";
import { summarizeTests } from "../src/test-summary.ts";

const XCODE_1 = "Xcode 27.1 Build version 27A400";
const XCODE_2 = "Xcode 27.2 Build version 27B52";

const job = (o: {
  image?: string;
  xcode?: string;
  runtimes?: Array<string>;
  hits?: number;
  misses?: number;
  old?: boolean;
  testCache?: boolean;
}): CiReport => ({
  version: 1,
  job: {
    workflow: "iOS",
    job: "app",
    runId: "1",
    runAttempt: 1,
    sha: "s",
    ref: "refs/heads/main",
    event: "push",
    pr: null,
    runner: `github-hosted macOS ARM64 ${o.image ?? "20261104.0337.1"}`,
    xcode: o.xcode ?? XCODE_2,
  },
  startedAt: 0,
  finishedAt: 300_000,
  cache: null,
  builds: [
    {
      title: "Build",
      startedAt: 0,
      wallMs: 200_000,
      status: "complete",
      categories: {},
      rules: [],
      targets: [],
      slowTasks: [],
      cacheHits: o.hits ?? 95,
      cacheMisses: o.misses ?? 5,
    },
  ],
  tests: [],
  catalogs: [],
  cars: [],
  problems: [],
  ...(o.testCache ? { testCache: { targets: [] } as unknown as CiReport["testCache"] } : {}),
  ...(o.old
    ? {}
    : {
        environment: {
          image: o.image ?? "20261104.0337.1",
          imageOs: "macos15",
          runtimes: o.runtimes ?? ["iOS Simulator 27.2 (24C55)"],
        },
      }),
});

const rows = (reports: ReadonlyArray<CiReport>) =>
  reports.map((report, i) => ({ id: 100 - i, createdAt: 1_000_000 - i * 1000, report }));

describe("environment", () => {
  it("reads the image version from older reports' runner", () => {
    expect(environmentOf(job({ old: true }))).toEqual({
      image: "20261104.0337.1",
      imageOs: null,
      xcode: XCODE_2,
      runtimes: null,
    });
    expect(
      environmentOf({
        ...job({ old: true }),
        job: { ...job({}).job, runner: "self-hosted macOS ARM64", xcode: "" },
      }),
    ).toMatchObject({ image: null, xcode: null });
  });

  it("takes each result bundle's runtime with its build", () => {
    const fixtures = join(import.meta.dirname, "fixtures");
    const run = summarizeTests(
      JSON.parse(readFileSync(join(fixtures, "xcresult-FixtureAppTests.json"), "utf8")),
    );
    expect(run.runtime).toMatch(/^iOS Simulator [\d.]+ \(\w+\)$/);
  });

  it("finds a new Xcode once, with the hit rate before and when it came back", () => {
    const history = [
      job({ xcode: XCODE_2, hits: 90, misses: 10 }),
      job({ xcode: XCODE_2, hits: 60, misses: 40 }),
      job({ xcode: XCODE_2, hits: 5, misses: 95 }),
      job({ xcode: XCODE_1 }),
      job({ xcode: XCODE_1 }),
      job({ xcode: XCODE_1, old: true }),
    ];
    const v = environmentView(rows(history))!;
    expect(v.shifts).toHaveLength(1);
    expect(v.shifts[0]).toMatchObject({
      jobId: 98,
      changes: [{ what: "xcode", from: "Xcode 27.1 (27A400)", to: "Xcode 27.2 (27B52)" }],
      hitRate: 0.05,
      before: 0.95,
      recoveredAfter: 2,
    });
    expect(v.shifts[0]!.changes.map((c) => c.what)).toEqual(["xcode"]);
  });

  it("does not flag every job while an image rolls out", () => {
    const a = "20261104.0337.1";
    const b = "20261111.0402.1";
    const v = environmentView(
      rows([
        job({ image: a }),
        job({ image: b }),
        job({ image: a }),
        job({ image: b }),
        job({ image: a }),
        job({ image: a }),
      ]),
    )!;
    expect(v.shifts.map((s) => s.jobId)).toEqual([97]);
    expect(v.shifts[0]!.changes).toEqual([
      { what: "image", from: `macos15 ${a}`, to: `macos15 ${b}` },
    ]);
  });

  it("says nothing for a repository's first job", () => {
    expect(environmentChanges(seenOf([]), environmentOf(job({})))).toEqual([]);
    expect(environmentView(rows([job({})]))!.shifts).toEqual([]);
  });

  it("words the job summary by what changed", () => {
    const before = rows([job({}), job({}), job({})]).map((r) => r.report);
    const history = (reports: ReadonlyArray<CiReport>) => ({
      typecheckBaselines: null,
      environment: environmentView(rows(reports)),
    });

    const xcode = environmentNotice(
      job({ xcode: "Xcode 27.3 Build version 27C10", hits: 3, misses: 97 }),
      history(before),
    )!;
    expect(xcode).toContain("Xcode changed (Xcode 27.2 (27B52) → Xcode 27.3 (27C10))");
    expect(xcode).toContain("this run fills the cache again: expect a slow build");
    expect(xcode).toContain("hit 3% in this job (95% before)");

    const image = environmentNotice(job({ image: "20261111.0402.1" }), history(before))!;
    expect(image).toContain(
      "The runner image changed (macos15 20261104.0337.1 → macos15 20261111.0402.1)",
    );
    expect(image).toContain(
      "Xcode is the same (Xcode 27.2 (27B52)), so compiled results still apply",
    );
    expect(image).not.toContain("fills the cache");
    const imageDrop = environmentNotice(
      job({ image: "20261111.0402.1", hits: 40, misses: 60 }),
      history(before),
    )!;
    expect(imageDrop).toContain("yet the hit rate fell to 40% (95% before)");

    const runtime = environmentNotice(
      job({ runtimes: ["iOS Simulator 27.2 (24C60)"], testCache: true }),
      history(before),
    )!;
    expect(runtime).toBe(
      "The tests ran on a new Simulator runtime (iOS Simulator 27.2 (24C55) → iOS Simulator 27.2 (24C60)). Cached test results are keyed by the runtime, so every test target runs in full this time.",
    );

    expect(environmentNotice(job({}), history(before))).toBeNull();
    expect(
      markdown(job({ xcode: "Xcode 27.3 Build version 27C10" }), [], history(before)),
    ).toContain("> [!NOTE]\n> Xcode changed");
    expect(markdown(job({}), [], history(before))).not.toContain("[!NOTE]");
  });
});
