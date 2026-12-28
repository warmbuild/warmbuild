import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { inRepo, run } from "./repo.ts";

const SPEC = "name: App\nsources:\n  - path: App\n  - path: AppTests\n";
const SWIFT_PACKAGE = "// swift-tools-version: 6.0\n";

const changeAfter = (before: Record<string, string>, after: Record<string, string>) =>
  inRepo((r) =>
    Effect.gen(function* () {
      r.write(before);
      const base = r.commit("before");
      r.write(after);
      return yield* run(r, base);
    }),
  );

describe("the file limit", () => {
  const pages = (count: number) =>
    Object.fromEntries(Array.from({ length: count }, (_, i) => [`site/page${i}.html`, `${i}\n`]));

  it.effect("counts only the files a project builds from", () =>
    Effect.gen(function* () {
      const s = yield* changeAfter({ "site/index.html": "0\n" }, pages(41));
      expect([s.all, s.reason]).toEqual([false, "no project or test file changed"]);
    }),
  );
});

describe("files an XcodeGen or SwiftPM project does not build from", () => {
  it.effect("selects nothing for a file next to project.yml that the spec does not name", () =>
    Effect.gen(function* () {
      const s = yield* changeAfter(
        { "app/project.yml": SPEC, "app/tool.sha256": "a\n" },
        { "app/tool.sha256": "b\n" },
      );
      expect([s.all, s.ids, s.reason]).toEqual([false, [], "no project or test file changed"]);
    }),
  );

  it.effect("runs everything for a resource inside a directory the spec names", () =>
    Effect.gen(function* () {
      const s = yield* changeAfter(
        { "app/project.yml": SPEC, "app/App/data.json": "{}\n" },
        { "app/App/data.json": '{"a":1}\n' },
      );
      expect(s.reason).toMatch(/data\.json changed \(a resource/);
    }),
  );

  it.effect("keeps every file when the spec includes another spec it cannot read", () =>
    Effect.gen(function* () {
      const s = yield* changeAfter(
        { "app/project.yml": `include:\n  - extra.yml\n${SPEC}`, "app/tool.sha256": "a\n" },
        { "app/tool.sha256": "b\n" },
      );
      expect(s.reason).toMatch(/tool\.sha256 changed \(a resource/);
    }),
  );

  it.effect("treats a package's Sources and Tests as built and its other files as not", () =>
    Effect.gen(function* () {
      const files = { "lib/Package.swift": SWIFT_PACKAGE, "lib/Sources/Lib/data.json": "{}\n" };
      const notes = yield* changeAfter(
        { ...files, "lib/notes.txt": "a\n" },
        { "lib/notes.txt": "b\n" },
      );
      expect([notes.all, notes.reason]).toEqual([false, "no project or test file changed"]);
      const data = yield* changeAfter(files, { "lib/Sources/Lib/data.json": '{"a":1}\n' });
      expect(data.reason).toMatch(/data\.json changed \(a resource/);
    }),
  );
});
