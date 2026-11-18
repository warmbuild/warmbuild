import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { stableNode } from "../src/Dev.ts";

describe("the node path the LaunchAgent runs", () => {
  it.effect(
    "is Homebrew's opt link, which survives brew upgrade node, not the versioned Cellar path",
    () =>
      Effect.gen(function* () {
        const brew = realpathSync(mkdtempSync(join(tmpdir(), "wb-brew-")));
        mkdirSync(join(brew, "Cellar/node/24.1.0/bin"), { recursive: true });
        writeFileSync(join(brew, "Cellar/node/24.1.0/bin/node"), "");
        mkdirSync(join(brew, "opt"));
        symlinkSync("../Cellar/node/24.1.0", join(brew, "opt/node"));
        expect(yield* stableNode(join(brew, "Cellar/node/24.1.0/bin/node"))).toBe(
          join(brew, "opt/node/bin/node"),
        );
        expect(yield* stableNode(join(brew, "opt/node/bin/node"))).toBe(
          join(brew, "opt/node/bin/node"),
        );
        // node@22 linked under its own name; without an opt link the real path stays.
        mkdirSync(join(brew, "Cellar/node@22/22.9.0/bin"), { recursive: true });
        writeFileSync(join(brew, "Cellar/node@22/22.9.0/bin/node"), "");
        expect(yield* stableNode(join(brew, "Cellar/node@22/22.9.0/bin/node"))).toBe(
          join(brew, "Cellar/node@22/22.9.0/bin/node"),
        );
        expect(yield* stableNode(process.execPath)).toBe(realpathSync(process.execPath));
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
