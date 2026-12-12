import { existsSync, mkdtempSync, readFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Exit, Layer } from "effect";
import { planEviction, type TierFile } from "../../src/local-tier/eviction.ts";
import { markUsed } from "../../src/local-tier/files.ts";
import {
  collectGarbage,
  DEFAULT_MAX_BYTES,
  maxBytesFrom,
  parseSize,
} from "../../src/local-tier/gc.ts";
import { sweepDue } from "../../src/local-tier/sweeper.ts";
import { LocalStore } from "../../src/local-tier/local-store.ts";

const GIB = 1024 ** 3;
const MINUTE = 60_000;
const NOW = 1_000 * 60 * MINUTE;

const file = (name: string, bytes: number, minutesAgo: number, kind: TierFile["kind"] = "object") =>
  ({ path: `/tier/${name}`, name, kind, bytes, usedAt: NOW - minutesAgo * MINUTE }) as TierFile;

const limits = { maxBytes: 100, freeBytes: undefined, reserveBytes: 0, now: NOW };
const names = (files: ReadonlyArray<TierFile>) => files.map((evicted) => evicted.name);

describe("local tier sizes", () => {
  it("reads du-style, unit and byte sizes, and nothing else", () => {
    expect(parseSize("20G")).toBe(20 * GIB);
    expect(parseSize("1.5g")).toBe(1.5 * GIB);
    expect(parseSize("512MiB")).toBe(512 * 1024 ** 2);
    expect(parseSize("10 GB")).toBe(10_000_000_000);
    expect(parseSize("4096")).toBe(4096);
    expect(parseSize("lots")).toBeUndefined();
    expect(parseSize("-1G")).toBeUndefined();
  });

  it.effect("takes the first setting given, the default without one, and rejects nonsense", () =>
    Effect.gen(function* () {
      expect(yield* maxBytesFrom([undefined, "2G", "3G"])).toBe(2 * GIB);
      expect(yield* maxBytesFrom([undefined, undefined])).toBe(DEFAULT_MAX_BYTES);
      const invalid = yield* Effect.exit(maxBytesFrom(["huge"]));
      expect(Exit.isFailure(invalid)).toBe(true);
    }),
  );
});

describe("eviction plan", () => {
  it("under the cap removes only old scratch files", () => {
    const files = [
      file("a", 40, 600),
      file("handoff", 10, 30, "scratch"),
      file("fresh-handoff", 10, 1, "scratch"),
    ];
    expect(names(planEviction(files, limits))).toEqual(["handoff"]);
  });

  it("over the cap removes the least recently used down to the low-water mark", () => {
    const files = [file("new", 30, 20), file("oldest", 30, 300), file("old", 30, 200)];
    const plan = planEviction(files, { ...limits, maxBytes: 60 });
    expect(names(plan)).toEqual(["oldest", "old"]);
  });

  it("keeps what a running build used in the last minutes, even over the cap", () => {
    const files = [file("now", 80, 1), file("before", 80, 2)];
    expect(planEviction(files, { ...limits, maxBytes: 10 })).toEqual([]);
  });

  it("makes room for the disk reserve below the cap", () => {
    const files = [file("a", 30, 300), file("b", 30, 200), file("c", 30, 100)];
    const disk = { maxBytes: 1000, freeBytes: 20, reserveBytes: 70 };
    const plan = planEviction(files, { ...limits, ...disk });
    expect(names(plan)).toEqual(["a", "b"]);
  });
});

describe("sweep schedule", () => {
  const quiet = { now: NOW, lastSweepAt: NOW - MINUTE, writtenSinceSweep: 0, maxBytes: 100 };

  it("sweeps hourly, after a large fill, and often while the disk is low", () => {
    expect(sweepDue({ ...quiet, freeBytes: 100 * GIB })).toBe(false);
    expect(sweepDue({ ...quiet, lastSweepAt: NOW - 61 * MINUTE, freeBytes: undefined })).toBe(true);
    expect(sweepDue({ ...quiet, writtenSinceSweep: 10, freeBytes: undefined })).toBe(true);
    expect(sweepDue({ ...quiet, freeBytes: GIB })).toBe(false);
    expect(sweepDue({ ...quiet, lastSweepAt: NOW - 6 * MINUTE, freeBytes: GIB })).toBe(true);
  });
});

const ageFile = (path: string, minutesAgo: number) => {
  const time = new Date(Date.now() - minutesAgo * MINUTE);
  utimesSync(path, time, time);
};

type StoreServices = LocalStore | NodeServices.NodeServices;
const withStore = <A, E>(dir: string, body: Effect.Effect<A, E, StoreServices>) =>
  body.pipe(Effect.provide(LocalStore.layer(dir).pipe(Layer.provideMerge(NodeServices.layer))));

describe("local tier sweep", () => {
  it.live("removes the least recently used objects and records the sweep", () =>
    Effect.gen(function* () {
      const dir = mkdtempSync(join(tmpdir(), "warmbuild-gc-"));
      const forgotten: Array<string> = [];
      const summary = yield* withStore(
        dir,
        Effect.gen(function* () {
          const local = yield* LocalStore;
          yield* local.putObject("old", new Uint8Array(600));
          yield* local.putObject("used", new Uint8Array(600));
          yield* local.putObject("new", new Uint8Array(600));
          ageFile(join(dir, "obj", "old"), 120);
          ageFile(join(dir, "obj", "used"), 180);
          ageFile(join(dir, "obj", "new"), 60);
          yield* local.getObject("used");
          yield* markUsed(yield* local.takeAccessed, Date.now() - 30 * MINUTE);
          return yield* collectGarbage(dir, {
            maxBytes: 1000,
            reserveBytes: 0,
            forget: (hexes) => Effect.sync(() => forgotten.push(...hexes)),
          });
        }),
      );
      expect(existsSync(join(dir, "obj", "old"))).toBe(false);
      expect(existsSync(join(dir, "obj", "new"))).toBe(false);
      expect(existsSync(join(dir, "obj", "used"))).toBe(true);
      expect(forgotten.sort()).toEqual(["new", "old"]);
      expect(summary).toMatchObject({ bytes: 600, maxBytes: 1000, evictedFiles: 2 });
      expect(JSON.parse(readFileSync(join(dir, "gc.json"), "utf8"))).toEqual(summary);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("writes a forgotten object again on its next put", () =>
    Effect.gen(function* () {
      const dir = mkdtempSync(join(tmpdir(), "warmbuild-gc-"));
      yield* withStore(
        dir,
        Effect.gen(function* () {
          const local = yield* LocalStore;
          yield* local.putObject("x", new Uint8Array(10));
          yield* local.putObject("x", new Uint8Array(10));
          expect(yield* local.takeAccessed).toEqual([join(dir, "obj", "x")]);
          ageFile(join(dir, "obj", "x"), 120);
          yield* collectGarbage(dir, { maxBytes: 1, reserveBytes: 0, forget: local.forget });
          expect(existsSync(join(dir, "obj", "x"))).toBe(false);
          yield* local.putObject("x", new Uint8Array(10));
          expect(existsSync(join(dir, "obj", "x"))).toBe(true);
          expect(yield* local.writtenBytes).toBe(20);
        }),
      );
    }),
  );
});
