import { describe, expect, it } from "@effect/vitest";
import { Schema } from "effect";
import { parseArgs, scopeOf, withFixedNarrowing } from "@warmbuild/testcache/narrowing";
import { forcedOff, markdown, Plan, plan } from "@warmbuild/testcache/plan";
import { found, keyedFixture } from "./testcache-fixtures.ts";

const planFixture = await keyedFixture();

describe("test-result cache plan", () => {
  const { targets } = planFixture;
  const [unit, ui] = [targets[0]!, targets[1]!];

  it("reads -only-testing and -skip-testing in both spellings", () => {
    expect(
      parseArgs(
        "-skip-testing:AppUITests -only-testing AppTests/CartTests -retry-tests-on-failure",
      ),
    ).toEqual({
      only: ["AppTests/CartTests"],
      skip: ["AppUITests"],
      rest: ["-retry-tests-on-failure"],
    });
    const n = parseArgs("-only-testing:AppTests/CartTests -only-testing:Other");
    expect([scopeOf(n, "AppTests"), scopeOf(n, "Other"), scopeOf(n, "AppUITests")]).toEqual([
      "partial",
      "whole",
      "none",
    ]);
  });

  it("skips the targets that passed before and runs the rest", () => {
    const pl = plan(targets, "", [found(ui.key, "AppUITests")], null, 5);
    expect(pl.tests).toBe("some");
    expect(pl.args).toEqual(["-skip-testing:AppUITests"]);
    expect(pl.targets.map((t) => [t.target, t.scope, t.reused?.runId ?? null])).toEqual([
      ["AppTests", "whole", null],
      ["AppUITests", "whole", "77"],
    ]);
    const md = markdown(pl, "acme/app");
    expect(md).toContain("1 of 2 test targets reused");
    expect(md).toContain(
      "| AppUITests | reused from run [77](https://github.com/acme/app/actions/runs/77) (commit abcdef1): 40 tests, 600 s |",
    );
  });

  it("runs nothing when every target passed before, and nothing is left of a selection", () => {
    expect(
      plan(targets, "", [found(unit.key, "AppTests"), found(ui.key, "AppUITests")], null).tests,
    ).toBe("none");
    const selected = plan(
      targets,
      "-only-testing:AppTests/CartTests",
      [found(unit.key, "AppTests")],
      null,
    );
    expect([selected.tests, selected.args]).toEqual(["none", ["-skip-testing:AppTests"]]);
  });

  it("keeps a selection's narrowing, which is never recorded, and the workflow's own skips", () => {
    const pl = plan(targets, "-skip-testing:AppUITests -only-testing:AppTests/CartTests", [], null);
    expect(pl.targets.map((t) => [t.target, t.scope])).toEqual([["AppTests", "partial"]]);
    expect(pl.args).toEqual(["-only-testing:AppTests/CartTests", "-skip-testing:AppUITests"]);
    expect(pl.tests).toBe("some");
    expect(plan(targets, "", [], null).tests).toBe("all");
  });

  it("records a target the workflow's own skip list narrows, under a key of its own", () => {
    const skips = "-skip-testing:AppTests/FlakyTests -skip-testing:AppUITests";
    const keyed = withFixedNarrowing(targets, skips);
    expect(keyed[0]!.key).not.toBe(unit.key);
    expect(keyed[1]!.key).toBe(ui.key);
    expect(
      withFixedNarrowing(targets, "-skip-testing:AppUITests -skip-testing:AppTests/FlakyTests")[0]!
        .key,
    ).toBe(keyed[0]!.key);
    expect(withFixedNarrowing(targets, "-skip-testing:AppTests/OtherTests")[0]!.key).not.toBe(
      keyed[0]!.key,
    );
    const first = plan(keyed, "", [], null, 5, skips);
    expect(first.targets.map((t) => [t.target, t.scope])).toEqual([["AppTests", "whole"]]);
    expect([first.tests, first.args]).toEqual([
      "some",
      ["-skip-testing:AppTests/FlakyTests", "-skip-testing:AppUITests"],
    ]);
    const again = plan(keyed, "", [found(keyed[0]!.key, "AppTests")], null, 5, skips);
    expect([again.tests, again.args]).toEqual([
      "none",
      ["-skip-testing:AppUITests", "-skip-testing:AppTests"],
    ]);
    const selected = plan(keyed, "-only-testing:AppTests/CartTests", [], null, 5, skips);
    expect(selected.targets.map((t) => t.scope)).toEqual(["partial"]);
  });

  it("looks nothing up when it is off or a commit asks for every test", () => {
    const pl = plan(targets, "", [found(ui.key, "AppUITests")], "cache-tests is false");
    expect([pl.tests, pl.targets.every((t) => t.reused === null)]).toEqual(["all", true]);
    expect(
      forcedOff({ head_commit: { message: "fix: flaky clock\n\n[warmbuild full tests]" } }),
    ).toMatch(/full tests/);
    expect(
      forcedOff({ pull_request: { title: "Refactor [Warmbuild Full Tests]", body: null } }),
    ).toMatch(/full tests/);
    expect(forcedOff({ head_commit: { message: "fix: nothing" } })).toBeNull();
  });
});

describe("the test-result cache plan file", () => {
  it("decodes the plan it writes", () => {
    const written = plan(
      planFixture.targets,
      "",
      [found(planFixture.targets[1]!.key, "AppUITests")],
      null,
      5,
    );
    const decoded = Schema.decodeUnknownSync(Plan)(JSON.parse(JSON.stringify(written)));
    expect(decoded).toEqual(written);
    expect(() => Schema.decodeUnknownSync(Plan)({ ...written, tests: "maybe" })).toThrow(
      'Expected "all" | "some" | "none"\n  at ["tests"]',
    );
  });
});
