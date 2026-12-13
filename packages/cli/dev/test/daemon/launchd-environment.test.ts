import { describe, expect, it } from "@effect/vitest";
import { launchdOutcomeLine } from "../../src/daemon/launchd-environment.ts";

describe("launchd's XCODE_XCCONFIG_FILE", () => {
  it("logs when the daemon set it or could not, and nothing when it was already right", () => {
    const xcconfig = "/Users/you/.warmbuild/warmbuild.xcconfig";
    expect(launchdOutcomeLine("kept", xcconfig)).toBeUndefined();
    expect(launchdOutcomeLine("set", xcconfig)).toBe(
      `warmbuild: launchd gives apps XCODE_XCCONFIG_FILE=${xcconfig}`,
    );
    expect(launchdOutcomeLine("failed", xcconfig)).toContain("trying again in a minute");
  });
});
