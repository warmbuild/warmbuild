import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { stableNode } from "../src/Dev.ts";

describe("the node path the LaunchAgent runs", () => {
  it("is Homebrew's opt link, which survives brew upgrade node, not the versioned Cellar path", () => {
    const brew = realpathSync(mkdtempSync(join(tmpdir(), "wb-brew-")));
    mkdirSync(join(brew, "Cellar/node/24.1.0/bin"), { recursive: true });
    writeFileSync(join(brew, "Cellar/node/24.1.0/bin/node"), "");
    mkdirSync(join(brew, "opt"));
    symlinkSync("../Cellar/node/24.1.0", join(brew, "opt/node"));
    expect(stableNode(join(brew, "Cellar/node/24.1.0/bin/node"))).toBe(join(brew, "opt/node/bin/node"));
    expect(stableNode(join(brew, "opt/node/bin/node"))).toBe(join(brew, "opt/node/bin/node"));
    // node@22 linked under its own name; without an opt link the real path stays.
    mkdirSync(join(brew, "Cellar/node@22/22.9.0/bin"), { recursive: true });
    writeFileSync(join(brew, "Cellar/node@22/22.9.0/bin/node"), "");
    expect(stableNode(join(brew, "Cellar/node@22/22.9.0/bin/node"))).toBe(join(brew, "Cellar/node@22/22.9.0/bin/node"));
    expect(stableNode(process.execPath)).toBe(realpathSync(process.execPath));
  });
});
