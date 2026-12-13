import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import type { BranchFailures } from "@warmbuild/api/branch-failures";
import type { CiReport, TestCase } from "@warmbuild/api/ci-report/ci-report";
import { ConfigProvider, Effect, Layer } from "effect";
import { failedTestsMarkdown, onlyTestingArguments } from "../src/failed-tests-summary.ts";
import { readHistory } from "../src/report-history.ts";
import { markdown } from "../src/report-summary.ts";
import { Transport, TransportError } from "@warmbuild/cas/transport/transport";

const testCase = (id: string, runs: number, failures: number): TestCase => ({
  id,
  ms: 10,
  runs,
  failures,
  result: failures >= runs ? "Failed" : "Passed",
});

const report = (cases: Array<TestCase>): CiReport => ({
  version: 1,
  job: {
    workflow: "iOS",
    job: "app",
    runId: "900",
    runAttempt: 1,
    sha: "s",
    ref: "refs/pull/7/merge",
    event: "pull_request",
    pr: 7,
    runner: "github-hosted macOS ARM64",
    xcode: "Xcode 27.2",
  },
  startedAt: 0,
  finishedAt: 60_000,
  cache: null,
  builds: [],
  tests: [
    {
      title: "Test",
      destination: "iPhone",
      startedAt: 0,
      wallMs: 1,
      waitMs: 0,
      afterMs: 0,
      testMs: 1,
      passed: 1,
      failed: 2,
      skipped: 0,
      flaky: 1,
      total: 4,
      cases,
    },
  ],
  catalogs: [],
  cars: [],
  problems: [],
});

const red = report([
  testCase("AppTests/CartTests/testAdd", 1, 1),
  testCase("AppTests/LayoutTests/testGrid", 1, 1),
  testCase("AppTests/PriceTests/testRound", 2, 1),
  testCase("AppTests/SlowTests/testSlow", 1, 0),
]);

const onMain: BranchFailures = {
  branch: "main",
  failures: [
    {
      id: "AppTests/LayoutTests/testGrid",
      runId: "880",
      runAttempt: 1,
      sha: "a",
      at: 1,
      passedOnRetry: false,
    },
    {
      id: "AppTests/PriceTests/testRound",
      runId: "870",
      runAttempt: 2,
      sha: "b",
      at: 0,
      passedOnRetry: true,
    },
    // This job itself, should the report have been stored already.
    {
      id: "AppTests/CartTests/testAdd",
      runId: "900",
      runAttempt: 1,
      sha: "s",
      at: 2,
      passedOnRetry: false,
    },
  ],
};

describe("failed tests in the job summary", () => {
  it("says which failures were already red on the default branch, with links to the runs", () => {
    const lines = failedTestsMarkdown(red, {
      failures: onMain,
      repositoryUrl: "https://github.com/acme/app",
    });
    expect(lines.slice(0, 5)).toEqual([
      "#### Failed and flaky tests",
      "",
      "- `AppTests/CartTests/testAdd` failed",
      "- `AppTests/LayoutTests/testGrid` failed; also failed on main in " +
        "[run 880](https://github.com/acme/app/actions/runs/880)",
      "- `AppTests/PriceTests/testRound` passed on retry; also failed on main in " +
        "[run 870](https://github.com/acme/app/actions/runs/870), then passed on retry",
    ]);
  });

  it("gives the arguments that run only the failed tests again", () => {
    const text = failedTestsMarkdown(red, { failures: null, repositoryUrl: null }).join("\n");
    expect(text).toContain(
      "'-only-testing:AppTests/CartTests/testAdd' '-only-testing:AppTests/LayoutTests/testGrid'",
    );
    expect(text).not.toContain("only-testing:AppTests/PriceTests");
    expect(text).not.toContain("also failed");
    expect(onlyTestingArguments(["T/S/it's()"])).toBe(`'-only-testing:T/S/it'\\''s()'`);
  });

  it("stays out of a green job's summary, and lists a red one's after the test runs", () => {
    expect(
      failedTestsMarkdown(report([testCase("A/B/c", 1, 0)]), {
        failures: null,
        repositoryUrl: null,
      }),
    ).toEqual([]);
    const text = markdown(red, [], { typecheckBaselines: null, branchFailures: onMain });
    expect(text.indexOf("#### Failed and flaky tests")).toBeGreaterThan(
      text.indexOf("Test on iPhone"),
    );
    expect(text).toContain("also failed on main in run 880");
  });
});

describe("reading the history", () => {
  const eventFile = () => {
    const file = join(mkdtempSync(join(tmpdir(), "warmbuild-event-")), "event.json");
    writeFileSync(file, JSON.stringify({ repository: { default_branch: "trunk" } }));
    return file;
  };

  const services = (asked: Array<string | undefined>) =>
    Layer.mergeAll(
      Layer.succeed(Transport, {
        insights: () => Effect.fail(new TransportError({ message: "down", unavailable: false })),
        branchFailures: (_repository: string | undefined, branch: string | undefined) =>
          Effect.sync(() => {
            asked.push(branch);
            return onMain;
          }),
      } as unknown as Transport["Service"]),
      ConfigProvider.layer(
        ConfigProvider.fromEnvRecord({
          GITHUB_EVENT_PATH: eventFile(),
          GITHUB_SERVER_URL: "https://github.com",
          GITHUB_REPOSITORY: "acme/app",
        }),
      ),
      NodeServices.layer,
    );

  it.effect("asks with the event's default branch, and keeps that answer when insights fail", () =>
    Effect.gen(function* () {
      const asked: Array<string | undefined> = [];
      const history = yield* readHistory(red).pipe(Effect.provide(services(asked)));
      expect(asked).toEqual(["trunk"]);
      expect(history).toMatchObject({
        typecheckBaselines: null,
        branchFailures: onMain,
        repositoryUrl: "https://github.com/acme/app",
      });
    }),
  );

  it.effect("does not ask when no test failed", () =>
    Effect.gen(function* () {
      const asked: Array<string | undefined> = [];
      const green = report([testCase("A/B/c", 1, 0)]);
      const history = yield* readHistory(green).pipe(Effect.provide(services(asked)));
      expect([asked, history]).toEqual([[], null]);
    }),
  );
});
