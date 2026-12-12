import { describe, expect, it } from "@effect/vitest";
import { agoText } from "../../src/ci-fill/notices.ts";
import type { Check } from "../../src/doctor/doctor.ts";
import { inTmp } from "../../src/doctor/checkout-checks.ts";
import { checkLines, formatChecks, lowHitRate } from "../../src/doctor/report.ts";
import { xcodeBuild, xcodeLabel } from "../../src/ci-fill/xcode-version.ts";

describe("doctor", () => {
  it("prints each check with its mark, and a fix as a command to copy or as an instruction", () => {
    const checks: ReadonlyArray<Check> = [
      {
        id: "server",
        ok: false,
        detail: "The cache server is not running.",
        fix: "warmbuild start   (in your repository)",
      },
      { id: "account", ok: true, detail: "Signed in to acme." },
      {
        id: "derived-data",
        ok: false,
        detail: "DerivedData is under /tmp.",
        fix: "Xcode > Settings > Locations > Derived Data: Default",
      },
      {
        id: "mapped",
        ok: false,
        detail: "App is not mapped.",
        fix: "warmbuild status lists the projects; check out main",
      },
      { id: "ci", ok: false, detail: "CI filled a commit this checkout lacks.", fix: "git fetch" },
      {
        id: "version",
        ok: true,
        skipped: true,
        detail: "Could not check the latest release: offline",
      },
    ];
    expect(formatChecks(checks)).toEqual([
      "  ✗ The cache server is not running.",
      "      warmbuild start",
      "      (in your repository)",
      "  ✓ Signed in to acme.",
      "  ! DerivedData is under /tmp.",
      "    fix: Xcode > Settings > Locations > Derived Data: Default",
      "  ! App is not mapped.",
      "    fix: warmbuild status lists the projects; check out main",
      "  ! CI filled a commit this checkout lacks.",
      "      git fetch",
      "  – Could not check the latest release: offline",
      "",
      "4 problems found.",
    ]);
    expect(checkLines([{ id: "account", ok: true, detail: "Signed in." }])).toEqual([
      "  ✓ Signed in.",
    ]);
  });

  it("says how long ago", () => {
    const now = 1_000_000_000_000;
    expect(agoText(now - 60_000, now)).toBe("under an hour ago");
    expect(agoText(now - 5 * 3600_000, now)).toBe("5 h ago");
    expect(agoText(now - 3 * 86_400_000, now)).toBe("3 days ago");
  });

  it("helpers", () => {
    expect(inTmp("/private/tmp/x")).toBe(true);
    expect(inTmp("/tmp")).toBe(true);
    expect(inTmp("/Users/a/tmpdir")).toBe(false);
    expect(xcodeBuild("Xcode 26.1 Build version 17B55")).toBe("17B55");
    expect(xcodeLabel("Xcode 26.1 Build version 17B55")).toBe("Xcode 26.1 (17B55)");
    expect(lowHitRate(3, 97)).toBe(true);
    expect(lowHitRate(3, 7)).toBe(false);
    expect(lowHitRate(90, 10)).toBe(false);
  });
});
