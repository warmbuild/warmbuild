import { describe, expect, it } from "@effect/vitest";
import { testTargets } from "@warmbuild/testcache/xctestrun-targets";
import { inputs, keys, products } from "./testcache-fixtures.ts";

describe("test-result cache keys", () => {
  it("reads both targets, with every product each one loads", () => {
    const p = products();
    const targets = testTargets(p.xctestrun, p.xctestrunFile, p.dd);
    expect(targets.map((t) => [t.name, t.bundle, t.ui])).toEqual([
      ["AppTests", "AppTests", false],
      ["AppUITests", "AppUITests", true],
    ]);
    expect(targets[1]!.products.map((x) => x.slice(p.root.length + 1))).toEqual([
      "Debug-iphonesimulator/App.app",
      "Debug-iphonesimulator/AppUITests-Runner.app",
      "Debug-iphonesimulator/AppUITests-Runner.app/PlugIns/AppUITests.xctest",
    ]);
    expect(JSON.stringify(targets[0]!.settings)).not.toContain(p.root);
    expect(JSON.stringify(targets[0]!.settings)).toContain("SimulatorRuntime-v24.2.8117.0/Library");
  });

  it("change a target's key only when what it loads, the destination, Xcode or the test environment changes", async () => {
    const p = products();
    const before = await keys(p);
    expect(await keys(p)).toEqual(before);
    p.file("App.app/PlugIns/AppTests.xctest/AppTests", "unit tests v2");
    const unitChanged = await keys(p);
    expect(unitChanged.AppTests).not.toBe(before.AppTests);
    expect(unitChanged.AppUITests).toBe(before.AppUITests);
    p.file("App.app/App", "app v2");
    const appChanged = await keys(p);
    expect(appChanged.AppTests).not.toBe(unitChanged.AppTests);
    expect(appChanged.AppUITests).not.toBe(unitChanged.AppUITests);
    expect(
      (
        await keys(p, {
          ...inputs,
          destination: { description: "", key: "simulator:iOS-27-1:23F1:iPhone-17" },
        })
      ).AppTests,
    ).not.toBe(appChanged.AppTests);
    expect(
      (await keys(p, { ...inputs, xcode: "Xcode 27.3 Build version 27C1" })).AppTests,
    ).not.toBe(appChanged.AppTests);
    expect((await keys(p, { ...inputs, env: { TEST_RUNNER_FLAG: "1" } })).AppTests).not.toBe(
      appChanged.AppTests,
    );
  });
});
