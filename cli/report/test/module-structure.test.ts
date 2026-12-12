import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import type { SplitCandidate } from "@warmbuild/api/Modules";
import { Effect } from "effect";
import { moduleStructure, readModuleStructure, withoutNested } from "@warmbuild/typecheck/module-structure";
import { inReport } from "./report-harness.ts";

// An app whose Server layer holds a Push folder that only the screens use: Push alone is inside the
// Server candidate and has the same users, so it says nothing new.
const app = (): Record<string, string> => {
  const files: Record<string, string> = {
    "apps/ios/project.yml": "targets:\n  App:\n    type: application\n    sources: [App]\n",
  };
  const body = (lines: number) => "  // logic\n".repeat(lines);
  for (let i = 0; i < 6; i++) {
    files[`apps/ios/App/Model/Model${i}.swift`] = `struct Model${i} { var id = ${i} }\n`;
  }
  for (let i = 0; i < 8; i++) {
    files[`apps/ios/App/Server/Sync${i}.swift`] =
      `final class Sync${i} {\n  var model = Model${i % 6}()\n}\n`;
  }
  for (let i = 0; i < 3; i++) {
    files[`apps/ios/App/Server/Push/Push${i}.swift`] = `struct Push${i} {\n${body(15)}}\n`;
  }
  for (let i = 0; i < 20; i++) {
    files[`apps/ios/App/UI/Screen${i}.swift`] =
      `struct Screen${i} {\n  let sync = Sync${i % 8}()\n  let push = Push${i % 3}()\n` +
      `  let other = Screen${(i + 1) % 20}()\n${body(30)}}\n`;
  }
  return files;
};

const candidate = (
  folder: string,
  files: Array<string>,
  usedBy: Array<string>,
): SplitCandidate => ({
  folder,
  files,
  fileCount: files.length,
  lines: files.length * 10,
  pulledIn: 0,
  usedBy,
});

describe("module structure", () => {
  it("leaves out a candidate inside a bigger one with the same users", () => {
    const [module] = moduleStructure(Object.keys(app()), (path) => app()[path] ?? null);
    const folders = module!.candidates.map((found) => found.folder);
    expect(folders).toContain("apps/ios/App/Server");
    expect(folders).not.toContain("apps/ios/App/Server/Push");
  });

  it("keeps a nested candidate whose users differ, and one that is not inside", () => {
    const big = candidate("Server", ["a", "b", "c", "d"], ["UI"]);
    const nestedOtherUsers = candidate("Server/Sync", ["a", "b"], ["Server"]);
    const nestedSameUsers = candidate("Server/Push", ["c", "d"], ["UI"]);
    const overlapping = candidate("Model", ["d", "e"], ["UI"]);
    const kept = withoutNested([nestedSameUsers, big, overlapping, nestedOtherUsers]);
    expect(kept.map((found) => found.folder)).toEqual(["Server", "Model", "Server/Sync"]);
  });

  it.effect("reads the same structure from a checkout on disk", () =>
    Effect.gen(function* () {
      const files = app();
      const root = mkdtempSync(join(tmpdir(), "wb-modules-"));
      for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), text);
      }
      const fromDisk = yield* inReport(readModuleStructure(root, Object.keys(files)));
      expect(fromDisk).toEqual(moduleStructure(Object.keys(files), (path) => files[path] ?? null));
      expect(fromDisk[0]?.target).toBe("App");
    }),
  );
});
