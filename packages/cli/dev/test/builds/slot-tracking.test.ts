import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { IDLE_MS } from "../../src/builds/tracking.ts";
import { devPaths } from "../../src/dev.ts";
import { writeXcconfig, xcconfigEnabled } from "../../src/dev-xcconfig.ts";
import { type SlotTracker, trackSlots } from "../../src/builds/slot-tracking.ts";
import { assignSlots, xcodeIdentifier } from "../../src/linked/worktree-slots.ts";
import { temp } from "../linked/repo-fixtures.ts";

describe("checkouts", () => {
  it.live("gives each worktree its own socket, looked up from its checkout's identifier", () =>
    Effect.gen(function* () {
      const paths = devPaths("/Users/dev/.warmbuild");
      const home = temp();
      const p = {
        ...paths,
        slotTable: join(home, "slots.json"),
        xcconfig: join(home, "x.xcconfig"),
        projects: join(home, "p.json"),
      };
      expect(xcodeIdentifier("/Users/dev/.herdr/worktrees/billet/props-set-2")).toBe(
        "_Users_dev__herdr_worktrees_billet_props_set_2",
      );
      expect(xcodeIdentifier("2x")).toBe("_2x");
      const first = yield* assignSlots(p, [
        "/Users/dev/app",
        "/Users/dev/app-b",
        "/Users/dev/app_b",
        "/Users/dev/app c",
      ]);
      expect(first).toEqual({ "/Users/dev/app": 0 });
      expect(yield* assignSlots(p, ["/Users/dev/new", "/Users/dev/app"])).toEqual({
        "/Users/dev/app": 0,
        "/Users/dev/new": 1,
      });
      expect(yield* assignSlots(p, ["/Users/dev/new", "/Users/dev/other"])).toEqual({
        "/Users/dev/new": 1,
        "/Users/dev/other": 0,
      });
      yield* writeXcconfig(p, true, new Map([["App", "ios"]]), { "/Users/dev/new": 1 });
      const text = readFileSync(p.xcconfig, "utf8");
      expect(text).toContain("WARMBUILD_SOCKET__Users_dev_new = /Users/dev/.warmbuild/s/1.sock\n");
      expect(text).toContain(
        "COMPILATION_CACHE_REMOTE_SERVICE_PATH = $(WARMBUILD_SOCKET_$(WARMBUILD_CHECKOUT:identifier):default=/Users/dev/.warmbuild/warmbuild.sock)\n",
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it("splits each socket's lookups into builds", () => {
    const t: SlotTracker = { slots: new Map() };
    expect(trackSlots(t, { "0": { hits: 10, misses: 2 } }, 1000)).toEqual(["0"]);
    expect(t.slots.get("0")!.build).toMatchObject({ hits: 10, misses: 2 });
    expect(trackSlots(t, { "0": { hits: 10, misses: 2 } }, 3000)).toEqual([]);
    trackSlots(t, { "0": { hits: 15, misses: 2 }, "1": { hits: 1, misses: 0 } }, 5000);
    expect(t.slots.get("0")!.build).toMatchObject({
      startedAt: 1000,
      endedAt: 5000,
      hits: 15,
      misses: 2,
    });
    trackSlots(
      t,
      { "0": { hits: 20, misses: 3 }, "1": { hits: 1, misses: 0 } },
      5000 + IDLE_MS + 1,
    );
    expect(t.slots.get("0")!.build).toMatchObject({
      startedAt: 5000 + IDLE_MS + 1,
      hits: 5,
      misses: 1,
    });
    expect(t.slots.get("1")!.build).toMatchObject({ hits: 1, misses: 0 });
  });

  it.live("empties the xcconfig when stopped, so builds run without the cache", () =>
    Effect.gen(function* () {
      const paths = devPaths(temp());
      expect(yield* writeXcconfig(paths, true)).toBe(true);
      expect(yield* writeXcconfig(paths, true)).toBe(false);
      yield* writeXcconfig(paths, false);
      expect(yield* xcconfigEnabled(paths)).toBe(false);
      expect(readFileSync(paths.xcconfig, "utf8")).not.toContain("COMPILATION_CACHE");
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
