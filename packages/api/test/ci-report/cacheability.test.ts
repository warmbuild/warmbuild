import { describe, expect, it } from "@effect/vitest";
import {
  classifyNote,
  groupReasons,
  jobCacheability,
  type CacheabilityReason,
} from "../../src/ci-report/cacheability.ts";

const TARGET = " (in target 'Pods' from project 'Pods')";

const classified = (message: string) => {
  const note = classifyNote(message);
  return note === null ? null : { kind: note.kind, what: note.what };
};

const because = (reason: string) => classified(`caching disabled because ${reason}`);

describe("classifyNote", () => {
  it("names the build setting behind each caching note", () => {
    expect(classified("Swift compiler caching requires explicit module build")).toEqual({
      kind: "setting",
      what: "SWIFT_ENABLE_EXPLICIT_MODULES = NO",
    });
    expect(classified("swift compiler caching requires integrated driver")).toEqual({
      kind: "setting",
      what: "SWIFT_USE_INTEGRATED_DRIVER = NO",
    });
    expect(classified("Swift compiler caching is not supported by toolchain")).toEqual({
      kind: "toolchain",
      what: "a Swift toolchain without caching (TOOLCHAINS)",
    });
    expect(classified("compile caching is not supported with implicit modules")).toEqual({
      kind: "setting",
      what: "CLANG_ENABLE_EXPLICIT_MODULES = NO",
    });
    expect(classified("Explicit modules is not supported with C_COMPILER_LAUNCHER")).toEqual({
      kind: "setting",
      what: "C_COMPILER_LAUNCHER",
    });
    expect(classified("Explicit modules is enabled but the compiler was not recognized")).toEqual({
      kind: "setting",
      what: "CC (a compiler other than clang)",
    });
  });

  it("names the flag clang cannot cache with", () => {
    const note = classifyNote(`incompatible option '-gmodules' with '-fcas-include-tree'${TARGET}`);
    expect(note).toMatchObject({ kind: "flag", what: "-gmodules" });
    expect(note?.message).toBe("incompatible option '-gmodules' with '-fcas-include-tree'");
    expect(note?.fix).toContain("-gmodules");
  });

  it("reads the reason after 'caching disabled because'", () => {
    expect(because("-fmodules is enabled")).toEqual({ kind: "flag", what: "-fmodules" });
    expect(because("assembler language mode")).toEqual({
      kind: "other",
      what: "assembly sources",
    });
    expect(because("AS_SECURE_LOG_FILE is set")).toEqual({
      kind: "setting",
      what: "AS_SECURE_LOG_FILE",
    });
    expect(because("the analyzer runs")).toEqual({
      kind: "setting",
      what: "RUN_CLANG_STATIC_ANALYZER = YES",
    });
    expect(because("  something new  ")).toEqual({ kind: "other", what: "something new" });
  });

  it("keeps any other caching note as Xcode wrote it, and ignores the rest", () => {
    expect(classified("cache   is disabled for this target")).toEqual({
      kind: "other",
      what: "cache is disabled for this target",
    });
    expect(classified("warning: unused variable 'cache'")).toBeNull();
  });
});

const reason = (target: string, what: string, tasks: number): CacheabilityReason => ({
  kind: "flag",
  target,
  what,
  fix: "remove it",
  message: what,
  tasks,
});

describe("jobCacheability", () => {
  it("adds up the builds and keeps the largest count of each target's reason", () => {
    const job = jobCacheability([
      {
        cacheability: {
          cacheable: 10,
          uncacheable: 2,
          targets: [],
          reasons: [reason("A", "-gmodules", 2)],
          scriptTargets: ["A"],
        },
      },
      {},
      {
        cacheability: {
          cacheable: 5,
          uncacheable: 4,
          targets: [],
          reasons: [reason("A", "-gmodules", 3), reason("B", "-fmodules", 4)],
          scriptTargets: ["A", "B"],
        },
      },
    ]);
    expect(job).toEqual({
      cacheable: 15,
      uncacheable: 6,
      reasons: [reason("B", "-fmodules", 4), reason("A", "-gmodules", 3)],
      scriptTargets: ["A", "B"],
    });
    expect(jobCacheability([{}])).toBeNull();
  });
});

describe("groupReasons", () => {
  it("groups targets by reason, the most tasks first", () => {
    const groups = groupReasons([
      reason("A", "-gmodules", 1),
      reason("B", "-fmodules", 3),
      reason("C", "-gmodules", 1),
    ]);
    expect(groups.map((group) => [group.what, group.tasks, group.targets])).toEqual([
      ["-fmodules", 3, ["B"]],
      ["-gmodules", 2, ["A", "C"]],
    ]);
  });
});
