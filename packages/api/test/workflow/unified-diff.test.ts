import { describe, expect, it } from "@effect/vitest";
import { addedLines, unifiedDiff } from "../../src/workflow/unified-diff.ts";

describe("unified diff", () => {
  it("is empty for equal texts", () => {
    expect(unifiedDiff("a", "x\n", "x\n")).toBe("");
  });

  it("prints a hunk with three lines of context", () => {
    const before = "1\n2\n3\n4\n5\n6\n7\n8\n";
    const after = "1\n2\n3\n4\nnew\n5\n6\n7\n8\n";
    expect(unifiedDiff("f", before, after)).toBe(
      "diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -2,6 +2,7 @@\n 2\n 3\n 4\n+new\n 5\n 6\n 7\n",
    );
    expect(addedLines(before, after)).toEqual([5]);
  });

  it("merges changes whose context overlaps and splits those far apart", () => {
    const lines = Array.from({ length: 20 }, (_, index) => String(index));
    const near = [...lines.slice(0, 5), "a", ...lines.slice(5, 8), "b", ...lines.slice(8)];
    expect(
      unifiedDiff("f", lines.join("\n") + "\n", near.join("\n") + "\n").match(/@@ /g),
    ).toHaveLength(1);
    const far = [...lines.slice(0, 2), "a", ...lines.slice(2, 17), "b", ...lines.slice(17)];
    expect(
      unifiedDiff("f", lines.join("\n") + "\n", far.join("\n") + "\n").match(/@@ -/g),
    ).toHaveLength(2);
  });
});
