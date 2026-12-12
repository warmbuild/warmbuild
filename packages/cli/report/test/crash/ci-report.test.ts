import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { collect } from "../../src/report.ts";
import { fit } from "../../src/report-fit.ts";
import { passingTestNodes, setup, testNodes } from "./fixtures.ts";
import { inReport } from "../report-harness.ts";

const CRASHED_TEST =
  "OurioUITests/RearrangeRoomTests/testAFineTurnTurnsFortyFiveDegreesAndCanBeTakenBack";

const crashedUiTestJob = () => {
  const s = setup();
  const dd = join(s.dir, "dd");
  mkdirSync(join(dd, "Logs/Test/Test-Billet.xcresult"), { recursive: true });
  const summary = {
    title: "Test - Billet",
    startTime: 1,
    finishTime: 2,
    passedTests: 1,
    failedTests: 1,
    skippedTests: 0,
    totalTestCount: 2,
  };
  const xcrun = (args: ReadonlyArray<string>) => {
    if (args[0] === "xcresulttool" && args[1] === "get") {
      const what = args.slice(2, 4).join(" ");
      if (what === "test-results summary") return JSON.stringify(summary);
      if (what === "test-results tests") return JSON.stringify({ testNodes });
      return undefined;
    }
    return s.xcrun(args);
  };
  const run = () =>
    inReport(
      collect({
        since: Date.now() - 60_000,
        workspace: s.dir,
        roots: [s.dir],
        diagnosticReports: [s.empty],
      }),
      { xcrun },
    );
  return { ...s, run };
};

describe("the CI report", () => {
  it.effect(
    "carries the job's crashes, symbolicated, and fits them into the upload limit text first",
    () =>
      Effect.gen(function* () {
        const j = crashedUiTestJob();
        const r = yield* j.run();
        expect(r.crashes?.map((c) => [c.process, c.test, c.symbolication.status])).toEqual([
          ["Billet", CRASHED_TEST, "full"],
          // The runner's binary is not in these products, so its frames keep the report's names.
          ["OurioUITests-Runner", CRASHED_TEST, "names"],
        ]);
        expect(r.problems).toEqual([]);
        const big = {
          ...r,
          crashes: Array.from({ length: 10 }, () => ({
            ...r.crashes![0]!,
            text: "x".repeat(40_000),
          })),
        };
        const fitted = fit(big);
        expect(fitted.crashes!.filter((c) => c.text)).toHaveLength(2);
        expect(fitted.crashes).toHaveLength(10);
      }),
  );

  it.effect("has no crashes field and runs no crash tools when nothing crashed", () =>
    Effect.gen(function* () {
      const j = crashedUiTestJob();
      const passing = passingTestNodes();
      testNodes.splice(0, 1, ...passing);
      try {
        const r = yield* j.run();
        expect(r.crashes).toBeUndefined();
        expect(
          j.calls.filter((c) => c[0] === "atos" || c[0] === "dsymutil" || c[1] === "export"),
        ).toEqual([]);
      } finally {
        testNodes.splice(
          0,
          1,
          ...JSON.parse(
            JSON.stringify(passing)
              .replace('"Passed"', '"Failed"')
              .replace('"ok"', '"com.ourio.app crashed"'),
          ),
        );
      }
    }),
  );
});
