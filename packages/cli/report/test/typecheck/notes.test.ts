import { describe, expect, it } from "@effect/vitest";
import { typecheckNotes } from "@warmbuild/xcode/typecheck-notes";
import { summarizeBuild } from "../../src/build/summary.ts";
import { activityLogFromXcresult } from "../../src/build/xcresult-activity-log.ts";
import { parsedLog } from "../report-harness.ts";
import { slf } from "../slf.ts";
import { GAVE_UP, TIMED } from "./fixtures.ts";

describe("type-check notes", () => {
  it("reads times and failures from compiler output, any line ending", () => {
    const notes = typecheckNotes(["Cache miss", GAVE_UP, ...TIMED, "            ^~~~~"].join("\r"));
    expect(notes.map((n) => [n.kind, n.line, n.ms, n.name])).toEqual([
      ["error", 104, 0, ""],
      ["function", 20, 1520, "getter for property 'body'"],
      ["expression", 24, 812, ""],
      ["function", 4, 240, "getter for property 'body'"],
      ["function", 3, 130, "instance method 'render(a:)'"],
    ]);
    expect(typecheckNotes("SwiftCompile normal arm64 X.swift\rCache hit")).toEqual([]);
  });

  it("finds them in Xcode's build log, once per place, with the target", () => {
    const log = parsedLog(
      slf([
        {
          signature:
            "SwiftCompile normal arm64 Compiling\\ ListRow.swift,\\ ListScreen.swift /x/ListRow.swift (in target 'FeatureUs' from project 'Features')",
          text: ["Cache miss", ...TIMED, GAVE_UP].join("\r"),
        },
        {
          signature:
            "SwiftCompile normal arm64 /x/ListScreen.swift (in target 'FeatureUs' from project 'Features')",
          text: GAVE_UP,
        },
      ]),
    );
    const b = summarizeBuild(log);
    expect(b.typecheck?.[0]).toMatchObject({ kind: "error", line: 104, target: "FeatureUs" });
    expect(b.typecheck?.filter((e) => e.kind === "error")).toHaveLength(1);
    expect(b.typecheck?.[1]).toMatchObject({ kind: "function", ms: 1520, target: "FeatureUs" });
  });

  it("finds them in a result bundle's build log", () => {
    const b = summarizeBuild(
      activityLogFromXcresult({
        title: "Build",
        startTime: 800_000_000,
        duration: 10,
        subsections: [
          {
            title: "Compile ListScreen.swift (in target 'FeatureUs' from project 'Features')",
            startTime: 800_000_001,
            duration: 3,
            commandInvocationDetails: {
              commandDetails:
                "SwiftCompile normal arm64 (in target 'FeatureUs' from project 'Features')",
              emittedOutput: `Cache miss\n${GAVE_UP}\n`,
            },
          },
        ],
      }),
    );
    expect(b.typecheck).toEqual([
      expect.objectContaining({ kind: "error", line: 104, target: "FeatureUs" }),
    ]);
  });
});

describe("cache results after diagnostics", () => {
  const WARNING =
    "/x/CatRoom.swift:274:64: warning: 'unowned' ownership of capture 'self' differs\r    cameraDirection: { [unowned self] in cameraDirection })\r                       ^";
  it("counts them in Xcode's build log", () => {
    const b = summarizeBuild(
      parsedLog(
        slf([
          {
            signature:
              "SwiftCompile normal arm64 Compiling\\ AppHeader.swift,\\ CatRoom.swift (in target 'Billet' from project 'Billet')",
            text: `${WARNING}\rCache miss`,
          },
          {
            signature:
              "SwiftCompile normal arm64 Compiling\\ HomeView.swift (in target 'Billet' from project 'Billet')",
            text: `${WARNING}\rCache hit\r`,
          },
          {
            signature:
              "SwiftEmitModule normal arm64 Emitting\\ module\\ for\\ Billet (in target 'Billet' from project 'Billet')",
            text: "Cache miss",
          },
          {
            signature:
              "SwiftCompile normal arm64 /x/Other.swift (in target 'Billet' from project 'Billet')",
            text: "/x/Other.swift:1:1: warning: Cache miss is not a line of its own",
          },
        ]),
      ),
    );
    expect(b.targets.find((t) => t.name === "Billet")).toMatchObject({
      cacheHits: 1,
      cacheMisses: 2,
    });
    expect([b.cacheHits, b.cacheMisses]).toEqual([1, 2]);
  });

  it("counts them in a result bundle's build log", () => {
    const b = summarizeBuild(
      activityLogFromXcresult({
        title: "Build",
        startTime: 800_000_000,
        duration: 10,
        subsections: [
          {
            title: "Compile AppHeader.swift (in target 'Billet' from project 'Billet')",
            startTime: 800_000_001,
            duration: 3,
            commandInvocationDetails: {
              commandDetails:
                "SwiftCompile normal arm64 (in target 'Billet' from project 'Billet')",
              emittedOutput: `${WARNING.replace(/\r/g, "\n")}\nCache hit\n`,
            },
          },
        ],
      }),
    );
    expect([b.cacheHits, b.cacheMisses]).toEqual([1, 0]);
    expect(b.categories.cache?.taskMs).toBeGreaterThan(0);
  });
});
