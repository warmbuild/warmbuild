import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { readJsonIfPresent, writeAtomic, writeIfChanged } from "../src/files.ts";

const Counter = Schema.Struct({ count: Schema.Number });

describe("state files", () => {
  it.effect("reads JSON that matches, and treats missing, broken or other JSON as absent", () =>
    Effect.gen(function* () {
      const dir = mkdtempSync(join(tmpdir(), "warmbuild-files-"));
      writeFileSync(join(dir, "good.json"), JSON.stringify({ count: 2 }));
      writeFileSync(join(dir, "broken.json"), "{ count:");
      writeFileSync(join(dir, "other.json"), JSON.stringify({ count: "two" }));
      expect(yield* readJsonIfPresent(join(dir, "good.json"), Counter)).toEqual({ count: 2 });
      expect(yield* readJsonIfPresent(join(dir, "missing.json"), Counter)).toBeUndefined();
      expect(yield* readJsonIfPresent(join(dir, "broken.json"), Counter)).toBeUndefined();
      expect(yield* readJsonIfPresent(join(dir, "other.json"), Counter)).toBeUndefined();
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("writes atomically into new directories, with the mode asked for", () =>
    Effect.gen(function* () {
      const path = join(mkdtempSync(join(tmpdir(), "warmbuild-files-")), "a", "b", "secret");
      yield* writeAtomic(path, "token", { mode: 0o600 });
      expect(readFileSync(path, "utf8")).toBe("token");
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(yield* writeIfChanged(path, "token")).toBe(false);
      expect(yield* writeIfChanged(path, "other")).toBe(true);
      expect(readFileSync(path, "utf8")).toBe("other");
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
