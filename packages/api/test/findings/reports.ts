import type { BuildLog, CiReport, TargetTime, TestCase } from "../../src/ci-report/ci-report.ts";

export const target = (
  name: string,
  compileMs: number,
  cache: { readonly hits: number; readonly misses: number },
): TargetTime => ({
  name,
  tasks: cache.hits + cache.misses,
  taskMs: compileMs,
  compileMs,
  cacheHits: cache.hits,
  cacheMisses: cache.misses,
});

export const build = (overrides: Partial<BuildLog> = {}): BuildLog => {
  const targets = overrides.targets ?? [];
  return {
    title: "Build App",
    startedAt: 0,
    wallMs: 60_000,
    status: "succeeded",
    categories: {},
    rules: [],
    slowTasks: [],
    cacheHits: targets.reduce((sum, each) => sum + each.cacheHits, 0),
    cacheMisses: targets.reduce((sum, each) => sum + each.cacheMisses, 0),
    ...overrides,
    targets,
  };
};

export const testRun = (cases: ReadonlyArray<TestCase>): CiReport["tests"][number] => ({
  title: "Test App",
  destination: "iPhone 17",
  startedAt: 0,
  wallMs: 1_000,
  waitMs: 0,
  afterMs: 0,
  testMs: 1_000,
  passed: 0,
  failed: 0,
  skipped: 0,
  flaky: 0,
  total: cases.length,
  cases,
});

export const report = (overrides: Partial<CiReport> = {}): CiReport => ({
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
    runner: "",
    xcode: "",
  },
  startedAt: 0,
  finishedAt: 1,
  cache: null,
  builds: [],
  tests: [],
  catalogs: [],
  cars: [],
  problems: [],
  ...overrides,
});
