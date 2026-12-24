import { describe, expect, it } from "@effect/vitest";
import { busyReason, type IdleFacts, MAX_LOAD_PER_CORE } from "../../src/prewarm/idle.ts";

const idle: IdleFacts = {
  loadPerCore: 0.1,
  onBattery: false,
  xcodebuilds: 0,
  compiling: false,
  cacheBusy: false,
};

describe("prewarm idle check", () => {
  it("lets an idle Mac on mains power prewarm", () => {
    expect(busyReason(idle)).toBeUndefined();
  });

  it("names what holds a prewarm back", () => {
    expect(busyReason({ ...idle, onBattery: true })).toBe("on battery");
    expect(busyReason({ ...idle, xcodebuilds: 1 })).toBe("1 xcodebuild running");
    expect(busyReason({ ...idle, cacheBusy: true })).toBe("a build is using the cache");
    expect(busyReason({ ...idle, compiling: true })).toBe("a compiler is running");
    expect(busyReason({ ...idle, loadPerCore: MAX_LOAD_PER_CORE })).toBe(
      `load 0.50 per core (prewarms below ${MAX_LOAD_PER_CORE})`,
    );
  });
});
