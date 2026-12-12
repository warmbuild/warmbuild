import type { StoredCiReport } from "@warmbuild/api";
import type { CiReport } from "@warmbuild/api/ci-report";

// CI job reports as the Action uploads them, small enough to read in a test.

export const T0 = 1_800_000_000_000;
const category = (ms: number) => ({ tasks: 1, taskMs: ms, wallMs: ms, soleMs: 0, shareMs: ms });
export const target = (
  name: string,
  compileMs: number,
  cacheHits: number,
  cacheMisses: number,
) => ({ name, tasks: 3, taskMs: compileMs + 10, compileMs, cacheHits, cacheMisses });
export const testCase = (id: string, ms: number, runs = 1, failures = 0) => ({
  id,
  ms,
  result: failures >= runs ? "Failed" : "Passed",
  runs,
  failures,
});

export interface JobOptions {
  readonly ref?: string;
  readonly event?: string;
  readonly pr?: number | null;
  readonly xcode?: string;
  readonly runner?: string;
  readonly targets?: ReadonlyArray<ReturnType<typeof target>>;
  readonly cases?: ReadonlyArray<ReturnType<typeof testCase>>;
  readonly selection?: CiReport["selection"];
  readonly merged?: ReadonlyArray<number>;
  readonly waitMs?: number;
}

export const report = (n: number, o: JobOptions = {}): CiReport => {
  const targets = o.targets ?? [target("App", 60_000, 40, 0), target("Core", 30_000, 20, 0)];
  const cases = o.cases ?? [
    testCase("AppTests/Login/testSignIn()", 4000),
    testCase("AppTests/Feed/testScroll()", 200),
  ];
  const hits = targets.reduce((a, t) => a + t.cacheHits, 0);
  const misses = targets.reduce((a, t) => a + t.cacheMisses, 0);
  return {
    version: 1,
    job: {
      workflow: "iOS",
      job: "app",
      runId: String(1000 + n),
      runAttempt: 1,
      sha: `${String(n).padStart(4, "0")}abcdef0123456789`,
      ref: o.ref ?? "refs/heads/main",
      event: o.event ?? "push",
      pr: o.pr ?? null,
      runner: o.runner ?? "macos-26 arm64",
      xcode: o.xcode ?? "26.2",
    },
    startedAt: T0 + n * 60_000,
    finishedAt: T0 + n * 60_000 + 300_000,
    cache: { hits: 90, misses: 10, bytesDown: 5e6, bytesUp: 0 },
    builds: [
      {
        title: "Build App",
        startedAt: T0,
        wallMs: 150_000,
        status: "succeeded",
        categories: { compile: category(100_000), link: category(20_000), other: category(30_000) },
        rules: [],
        targets: [...targets],
        slowTasks: [{ rule: "SwiftCompile", target: "App", item: "Big.swift", ms: 30_000 }],
        cacheHits: hits,
        cacheMisses: misses,
      },
    ],
    tests: [
      {
        title: "Test App",
        destination: "iPhone 17",
        startedAt: T0,
        wallMs: 100_000,
        waitMs: o.waitMs ?? 20_000,
        afterMs: 5_000,
        testMs: 60_000,
        passed: cases.filter((c) => c.result === "Passed").length,
        failed: cases.filter((c) => c.result === "Failed").length,
        skipped: 0,
        flaky: cases.filter((c) => c.failures > 0 && c.failures < c.runs).length,
        total: cases.length,
        cases: [...cases],
      },
    ],
    catalogs: [],
    cars: [],
    ...(o.selection ? { selection: o.selection } : {}),
    ...(o.merged ? { merged: [...o.merged] } : {}),
    problems: [],
  };
};

export const stored = (n: number, o: JobOptions = {}, repository = "acme/app"): StoredCiReport => ({
  id: n,
  repository,
  createdAt: T0 + n * 60_000,
  report: report(n, o),
});

// Newest first, as the store returns them.
export const newestFirst = (rows: ReadonlyArray<StoredCiReport>) =>
  [...rows].sort((a, b) => b.createdAt - a.createdAt);

export const selection = (
  o: Partial<NonNullable<CiReport["selection"]>> = {},
): NonNullable<CiReport["selection"]> => ({
  all: false,
  reason: "3 changed files reach 2 test suites",
  base: "main",
  changed: 3,
  selectedTests: 2,
  totalTests: 40,
  ids: ["AppTests/Login", "AppTests/Feed"],
  targets: ["AppTests"],
  ...o,
});

// The repository's history: main builds, a PR with test selection, a flaky and a failing test, and
// a target that starts missing after an Xcode update.
export const history = (): Array<StoredCiReport> =>
  newestFirst([
    stored(1),
    stored(2, {
      cases: [
        testCase("AppTests/Login/testSignIn()", 4000),
        testCase("AppTests/Net/testRetry()", 900, 2, 1),
      ],
    }),
    stored(3, { ref: "refs/pull/42/merge", event: "pull_request", pr: 42, selection: selection() }),
    stored(4, {
      merged: [42],
      cases: [
        testCase("AppTests/Login/testSignIn()", 4000),
        testCase("AppTests/Cart/testTotal()", 300, 1, 1),
      ],
    }),
    stored(5, {
      xcode: "26.3",
      targets: [target("App", 60_000, 10, 30), target("Core", 30_000, 20, 0)],
      cases: [
        testCase("AppTests/Cart/testTotal()", 300, 1, 1),
        testCase("AppTests/Net/testRetry()", 800, 2, 1),
      ],
    }),
  ]);
