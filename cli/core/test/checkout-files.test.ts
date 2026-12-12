import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { withCheckoutFiles } from "../src/checkout-files.ts";

// A checkout where each file names the next one to read.
const chain = () => {
  const root = mkdtempSync(join(tmpdir(), "warmbuild-checkout-"));
  mkdirSync(join(root, "dir"));
  writeFileSync(join(root, "a.txt"), "dir/b.txt");
  writeFileSync(join(root, "dir/b.txt"), "c.txt");
  writeFileSync(join(root, "c.txt"), "missing.txt");
  return root;
};

describe("checkout files", () => {
  it.effect("reruns the planner until every file it asks for is read, absent ones as null", () =>
    Effect.gen(function* () {
      const root = chain();
      let runs = 0;
      const followed = yield* withCheckoutFiles(root, ["a.txt"], (read) => {
        runs += 1;
        const seen: Array<string | null> = [];
        let next: string | null = "a.txt";
        while (next !== null) {
          const text = read(next);
          seen.push(text);
          next = text;
        }
        return seen;
      });
      expect(followed).toEqual(["dir/b.txt", "c.txt", "missing.txt", null]);
      // One run with a.txt, then one per file it led to.
      expect(runs).toBe(4);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("runs once when the likely files are all it reads", () =>
    Effect.gen(function* () {
      const root = chain();
      let runs = 0;
      const text = yield* withCheckoutFiles(root, ["a.txt", "nope.txt"], (read) => {
        runs += 1;
        return [read("a.txt"), read("nope.txt")];
      });
      expect(text).toEqual(["dir/b.txt", null]);
      expect(runs).toBe(1);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
