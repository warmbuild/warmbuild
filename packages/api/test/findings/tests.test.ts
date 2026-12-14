import { describe, expect, it } from "@effect/vitest";
import { flakyTests } from "../../src/findings/tests.ts";
import { report, testRun } from "./reports.ts";

describe("flakyTests", () => {
  it("lists tests that failed and passed for the same code", () => {
    const retried = report({
      tests: [
        testRun([
          { id: "AppTests/Sync/testPull", ms: 3_000, result: "Passed", runs: 3, failures: 2 },
          { id: "AppTests/Sync/testPush", ms: 100, result: "Passed", runs: 1, failures: 0 },
        ]),
      ],
    });
    const failed = report({
      tests: [
        testRun([
          { id: "AppTests/Sync/testPush", ms: 100, result: "Failed", runs: 1, failures: 1 },
        ]),
      ],
    });
    expect(flakyTests([retried, failed])).toMatchInlineSnapshot(`
      [
        {
          "detail": "These tests failed and passed for the same code: on a retry in the same run, or across the last 2 builds.",
          "fix": "Fix or quarantine them. Each flaky failure costs a retry at best and a rerun of the whole job at worst; the saving counts only the retries.",
          "items": [
            {
              "name": "AppTests/Sync/testPull",
              "value": "1 retried, 0 failed, 0 passed",
            },
            {
              "name": "AppTests/Sync/testPush",
              "value": "0 retried, 1 failed, 1 passed",
            },
          ],
          "kind": "flaky-tests",
          "saveMs": 1000,
          "title": "2 flaky tests",
        },
      ]
    `);
    expect(flakyTests([failed])).toEqual([]);
  });
});
