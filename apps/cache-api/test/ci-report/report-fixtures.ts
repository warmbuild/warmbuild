import type { CiReport } from "@warmbuild/api/ci-report/ci-report";
import type { makeTestApp } from "../helpers.ts";

export const report = (overrides: Partial<CiReport> = {}): CiReport => ({
  version: 1,
  job: {
    workflow: "iOS",
    job: "app",
    runId: "42",
    runAttempt: 1,
    sha: "abc",
    ref: "refs/pull/7/merge",
    event: "pull_request",
    pr: 7,
    runner: "github-hosted macOS ARM64",
    xcode: "Xcode 26.6",
  },
  startedAt: 1_700_000_000_000,
  finishedAt: 1_700_000_600_000,
  cache: { hits: 10, misses: 2, bytesDown: 1000, bytesUp: 0 },
  builds: [],
  tests: [],
  catalogs: [
    { path: "App/Assets.xcassets", images: 3, svg: 1, pdf: 0, vectorPreserved: 1, bytes: 1234 },
  ],
  cars: [],
  problems: [],
  ...overrides,
});

export const post = (app: ReturnType<typeof makeTestApp>["app"], token: string, body: unknown) =>
  app.fetch(
    new Request("http://cache/v1/ci-report", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
