import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { HANDOFFS, LocalStore } from "../../src/local-tier/local-store.ts";

const payload = (size: number) => new Uint8Array(size).map((_, index) => index % 251);

describe("handoff files", () => {
  it.effect("gives each request a file of its own, so two builds can move theirs", () =>
    Effect.gen(function* () {
      const dir = mkdtempSync(join(tmpdir(), "warmbuild-handoff-"));
      const blob = payload(4096);
      const [first, second] = yield* Effect.gen(function* () {
        const local = yield* LocalStore;
        return [yield* local.writeOut(blob), yield* local.writeOut(blob)] as const;
      }).pipe(Effect.provide(LocalStore.layer(dir)));
      expect(first).not.toBe(second);
      expect(new Uint8Array(readFileSync(first))).toEqual(blob);
      expect(new Uint8Array(readFileSync(second))).toEqual(blob);
      expect(readdirSync(join(dir, HANDOFFS))).toHaveLength(2);
      expect(readdirSync(dir).toSorted()).toEqual(["kv", "obj", "out", "tmp"]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
