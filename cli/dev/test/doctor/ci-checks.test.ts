import { describe, expect, it } from "@effect/vitest";
import { noticesLines, plainStyle } from "@warmbuild/core/terminal/output";
import { VERSION } from "@warmbuild/core/version";
import { Effect } from "effect";
import { type CiFill, type CiFillState, ciFillState } from "../../src/ci-fill/ci-fill.ts";
import { ciFillNotices } from "../../src/ci-fill/notices.ts";
import { devPaths } from "../../src/dev.ts";
import { diagnose } from "../../src/doctor/doctor.ts";
import { linkRepo } from "../../src/linked/repos.ts";
import { app, byId, CI_FILL, git, services, temp, XCODE_26_1 } from "./fixtures.ts";

describe("doctor", () => {
  it.live("compares Xcode and the commit with CI's last fill", () =>
    Effect.gen(function* () {
      const paths = devPaths(temp());
      const dir = app();
      const fillSha = git(dir, "rev-parse", "HEAD");
      git(dir, "remote", "add", "origin", "git@github.com:acme/app.git");
      git(dir, "commit", "-q", "--allow-empty", "-m", "two");
      git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
      yield* linkRepo(paths, dir);
      const fill = {
        id: 7,
        sha: fillSha,
        ref: "refs/heads/main",
        createdAt: Date.now() - 3600_000,
        xcode: "Xcode 26.1 Build version 17B55",
        hits: 90,
        misses: 10,
      };
      const checks = yield* diagnose({
        paths,
        cwd: dir,
        network: true,
        answers: () => Effect.succeed(true),
        xcodeDerivedData: Effect.succeed(undefined),
        xcode: Effect.succeed("Xcode 27.1 Build version 18A10"),
        latest: Effect.succeed(VERSION),
        ci: () => Effect.succeed(fill),
        account: { tenant: "acme", expiresAt: Date.now() + 86_400_000 },
      });
      expect(byId(checks, "xcode")).toMatchObject({
        ok: false,
        detail: expect.stringContaining("Xcode 26.1 (17B55)"),
      });
      expect(byId(checks, "ci")).toMatchObject({
        ok: false,
        detail: expect.stringContaining("1 newer commit"),
      });
      expect(byId(checks, "version")).toMatchObject({ ok: true });
      const none = yield* diagnose({
        paths,
        cwd: dir,
        network: true,
        answers: () => Effect.succeed(true),
        xcodeDerivedData: Effect.succeed(undefined),
        latest: Effect.succeed("99.0.0"),
        ci: () => Effect.succeed(undefined),
        account: { tenant: "acme", expiresAt: Date.now() + 86_400_000 },
      });
      expect(byId(none, "ci")).toMatchObject({
        ok: false,
        fix: expect.stringContaining("warmbuild/action@v1"),
      });
      expect(byId(none, "version")).toMatchObject({ ok: false, fix: "warmbuild update" });
    }).pipe(Effect.provide(services)),
  );

  it.live("decides what start says about CI's fill", () =>
    Effect.gen(function* () {
      const dir = app();
      const fill = { ...CI_FILL, createdAt: Date.now() };
      const ask = (signedIn: boolean, lookUp: () => Effect.Effect<CiFill | undefined, unknown>) =>
        ciFillState({
          checkout: dir,
          signedIn,
          timeout: "1 second",
          lookUp,
          xcode: Effect.succeed(XCODE_26_1),
        });
      const filled = () => Effect.succeed(fill);
      expect(
        yield* ciFillState({ checkout: undefined, signedIn: true, timeout: "1 second" }),
      ).toEqual({ kind: "no-checkout" });
      expect(yield* ask(true, filled)).toEqual({ kind: "not-on-github", checkout: dir });
      git(dir, "remote", "add", "origin", "https://github.com/acme/app.git");
      expect(yield* ask(false, filled)).toEqual({ kind: "signed-out", repository: "acme/app" });
      expect(yield* ask(true, filled)).toEqual({
        kind: "filled",
        repository: "acme/app",
        fill,
        mine: XCODE_26_1,
      });
      expect(yield* ask(true, () => Effect.succeed(undefined))).toEqual({
        kind: "unfilled",
        repository: "acme/app",
        mine: XCODE_26_1,
      });
      const offline = yield* ask(true, () => Effect.fail(new Error("fetch failed")));
      expect(offline).toEqual({
        kind: "unreachable",
        repository: "acme/app",
        reason: "fetch failed",
      });
      const hanging = yield* ask(true, () => Effect.never);
      expect(hanging.kind).toBe("unreachable");
    }).pipe(Effect.provide(services)),
  );

  it("says whether CI has filled the cache for this Xcode", () => {
    const now = CI_FILL.createdAt + 3 * 3600_000;
    const repository = "acme/app";
    const linesOf = (state: CiFillState) => noticesLines(plainStyle, ciFillNotices(state, now));
    expect(linesOf({ kind: "filled", repository, fill: CI_FILL, mine: XCODE_26_1 })).toEqual([
      "  ✓ CI has filled the cache for acme/app with Xcode 26.1 (17B55), as this Mac has " +
        "(main at 0123abcd, 3 h ago, its own hit rate 90%).",
    ]);
    const other = linesOf({
      kind: "filled",
      repository,
      fill: CI_FILL,
      mine: "Xcode 27.1 Build version 18A10",
    });
    expect(other).toHaveLength(2);
    expect(other[0]).toMatch(/^  ! .*not with this Mac's Xcode 27.1 \(18A10\)/);
    expect(other[0]).toContain("a different Xcode version never hits");
    expect(other[1]).toBe(
      "    Use the same Xcode as CI (xcode-select -s), or move CI to Xcode 27.1 (18A10).",
    );
    const unknownXcode = linesOf({ kind: "filled", repository, fill: CI_FILL, mine: undefined });
    expect(unknownXcode[1]).toContain("– Could not read this Mac's Xcode");
    expect(linesOf({ kind: "unfilled", repository, mine: XCODE_26_1 })).toEqual([
      "  ! CI has not filled the cache for acme/app yet: builds compile locally until it does.",
      "    The GitHub Action warmbuild/action@v1 fills it on a push to the default branch, " +
        "building with Xcode 26.1 (17B55), as this Mac has; a different Xcode version never hits.",
    ]);
    expect(linesOf({ kind: "signed-out", repository })).toEqual([
      "  ! CI cache: not signed in, so whether CI has filled it for acme/app is unknown and " +
        "nothing from CI hits. Run:",
      "      warmbuild login",
    ]);
    expect(linesOf({ kind: "unreachable", repository, reason: "timed out" })[0]).toContain(
      "offline? timed out",
    );
    expect(linesOf({ kind: "not-on-github", checkout: "/x" })[0]).toContain("no GitHub remote");
    expect(linesOf({ kind: "no-checkout" })).toEqual([]);
    const noLookups = { ...CI_FILL, hits: 0, misses: 0 };
    expect(
      linesOf({ kind: "filled", repository, fill: noLookups, mine: XCODE_26_1 })[0],
    ).not.toContain("hit rate");
  });
});
