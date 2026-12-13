import { describe, expect, it } from "@effect/vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { mergedOf } from "../src/report-inputs.ts";
import { inReport } from "./report-harness.ts";

describe("merged pull requests", () => {
  it.effect("reads squash and merge commit titles from a push event", () =>
    Effect.gen(function* () {
      const dir = mkdtempSync(join(tmpdir(), "wb-ev-"));
      try {
        const path = join(dir, "event.json");
        writeFileSync(
          path,
          JSON.stringify({
            commits: [
              { message: "feat: x (#12)\n\nbody (#99)" },
              { message: "Merge pull request #13 from a/b" },
              { message: "chore: no number" },
            ],
          }),
        );
        expect(
          yield* inReport(mergedOf(), {
            env: { GITHUB_EVENT_NAME: "push", GITHUB_EVENT_PATH: path },
          }),
        ).toEqual([12, 13]);
        expect(
          yield* inReport(mergedOf(), {
            env: { GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: path },
          }),
        ).toEqual([]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }),
  );
});
