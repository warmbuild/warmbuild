import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { frameKey, frameOf, type Ips, type Lookup } from "@warmbuild/crash/ips";
import type { IpsFrame } from "@warmbuild/crash/ips-schema";
import { symbolicate } from "@warmbuild/crash/symbolicate";
import { inReport } from "../report-harness.ts";

const OWN_IMAGE = {
  name: "Billet",
  path: "/nonexistent/Billet.app/Billet",
  uuid: "0BAD0BAD-0BAD-0BAD-0BAD-0BAD0BAD0BAD",
};
const SYSTEM_IMAGE = { name: "libsystem_kernel.dylib", path: "/usr/lib/system/libsystem_kernel" };

const crashWith = (frames: ReadonlyArray<IpsFrame>): Ips => ({
  header: { bug_type: "309" },
  body: {
    faultingThread: 0,
    threads: [{ triggered: true, frames: [...frames] }],
    usedImages: [OWN_IMAGE, SYSTEM_IMAGE],
  },
});

const noLookup: Lookup = new Map();

describe("a crash frame", () => {
  it("prefers what atos resolved over what the report says", () => {
    const frame: IpsFrame = { imageIndex: 0, imageOffset: 16, symbol: "main" };
    const lookup: Lookup = new Map([
      [frameKey(frame), { symbol: "Billet.start()", file: "Billet.swift", line: 12 }],
    ]);
    expect(frameOf(crashWith([frame]).body, frame, lookup)).toEqual({
      module: "Billet",
      symbol: "Billet.start()",
      file: "Billet.swift",
      line: 12,
      own: true,
    });
  });

  it("hides compiler-generated files and the line that goes with them", () => {
    const frame: IpsFrame = {
      imageIndex: 0,
      imageOffset: 16,
      sourceFile: "<compiler-generated>",
      sourceLine: 0,
    };
    const shown = frameOf(crashWith([frame]).body, frame, noLookup);
    expect(shown.file).toBeNull();
    expect(shown.line).toBeNull();
    expect(shown.symbol).toBe("0x10");
  });

  it("names an unknown image ??? and does not count it as the job's own", () => {
    const frame: IpsFrame = { imageIndex: 9, imageOffset: 255 };
    expect(frameOf(crashWith([frame]).body, frame, noLookup)).toEqual({
      module: "???",
      symbol: "0xff",
      file: null,
      line: null,
      own: false,
    });
  });
});

const statusOf = (frames: ReadonlyArray<IpsFrame>) =>
  Effect.gen(function* () {
    const options = { products: [], tmp: mkdtempSync(join(tmpdir(), "warmbuild-symbols-")) };
    const symbolicated = yield* symbolicate([crashWith(frames)], options);
    return symbolicated.reports[0]!.status;
  });

describe("the symbolication status without debug files", () => {
  it.effect("counts only the job's own frames", () =>
    Effect.gen(function* () {
      const named = { imageIndex: 0, imageOffset: 1, symbol: "start" };
      const withLine = { imageIndex: 0, imageOffset: 2, sourceFile: "A.swift", sourceLine: 3 };
      const bare = { imageIndex: 0, imageOffset: 3 };
      const system = { imageIndex: 1, imageOffset: 4, sourceFile: "k.c", sourceLine: 5 };
      expect(yield* statusOf([withLine, system])).toBe("full");
      expect(yield* statusOf([withLine, named])).toBe("partial");
      expect(yield* statusOf([named, bare, system])).toBe("names");
      expect(yield* statusOf([bare, system])).toBe("none");
      expect(yield* statusOf([system])).toBe("none");
    }).pipe(inReport),
  );
});
