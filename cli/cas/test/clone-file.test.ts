import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { cloneOrCopy, clonesSupported } from "@warmbuild/core/clone-file";
import { LocalStore } from "../src/local-store.ts";

// This runs on Linux CI (ext4: no clones) and on a Mac (APFS: clones). Both paths must hand out
// files of their own with the payload's bytes.

const payload = (size: number) => new Uint8Array(size).map((_, index) => index % 251);

describe("clones", () => {
  it.effect("probes without leaving files behind", () =>
    Effect.gen(function* () {
      const dir = mkdtempSync(join(tmpdir(), "warmbuild-clone-"));
      const supported = yield* clonesSupported(dir);
      expect(typeof supported).toBe("boolean");
      expect(readdirSync(dir)).toEqual([]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("falls back to a copy where the file system cannot clone", () =>
    Effect.gen(function* () {
      const dir = mkdtempSync(join(tmpdir(), "warmbuild-clone-"));
      writeFileSync(join(dir, "source"), "bytes");
      yield* cloneOrCopy(join(dir, "source"), join(dir, "copy"));
      expect(readFileSync(join(dir, "copy"), "utf8")).toBe("bytes");
    }),
  );
});

describe("handoff files", () => {
  it.effect("gives each request a file of its own, kept once in blob/ only where clones work", () =>
    Effect.gen(function* () {
      const dir = mkdtempSync(join(tmpdir(), "warmbuild-handoff-"));
      const blob = payload(4096);
      const [first, second, clones] = yield* Effect.gen(function* () {
        const local = yield* LocalStore;
        const first = yield* local.writeOut(blob);
        const second = yield* local.writeOut(blob);
        return [first, second, yield* clonesSupported(join(dir, "tmp"))] as const;
      }).pipe(Effect.provide(LocalStore.layer(dir)));
      expect(first).not.toBe(second);
      expect(new Uint8Array(readFileSync(first))).toEqual(blob);
      expect(new Uint8Array(readFileSync(second))).toEqual(blob);
      expect(readdirSync(join(dir, "blob")).length).toBe(clones ? 1 : 0);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
