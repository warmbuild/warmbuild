import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_MS_PER_MISS } from "@warmbuild/api/time-saved";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { COLD_BUILDS_FILE, localMissCostMs, rememberColdBuild } from "../src/cold-builds.ts";
import { inReport } from "./report-harness.ts";

const storeDir = () => mkdtempSync(join(tmpdir(), "warmbuild-cold-builds-"));

describe("the local cost of a miss", () => {
  it.effect("is the default until a cold build is remembered", () =>
    Effect.gen(function* () {
      const store = storeDir();
      expect(yield* localMissCostMs(store)).toBe(DEFAULT_MS_PER_MISS);
      yield* rememberColdBuild(store, { hits: 100, misses: 1, durationMs: 9_000 });
      expect(yield* localMissCostMs(store)).toBe(DEFAULT_MS_PER_MISS);
    }).pipe(inReport),
  );

  it.effect("averages the remembered cold builds", () =>
    Effect.gen(function* () {
      const store = storeDir();
      yield* rememberColdBuild(store, { hits: 0, misses: 100, durationMs: 30_000 });
      yield* rememberColdBuild(store, { hits: 0, misses: 100, durationMs: 20_000 });
      expect(yield* localMissCostMs(store)).toBe(250);
      const saved = JSON.parse(readFileSync(join(store, COLD_BUILDS_FILE), "utf8"));
      expect(saved.builds).toHaveLength(2);
    }).pipe(inReport),
  );
});
