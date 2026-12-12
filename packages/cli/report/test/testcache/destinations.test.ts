import { describe, expect, it } from "@effect/vitest";
import { matchDevice, parseDestination } from "@warmbuild/testcache/destination";

describe("test destinations", () => {
  const runtimes = [
    { identifier: "iOS-26-0", version: "26.0" },
    { identifier: "iOS-27-2", version: "27.2" },
  ];
  const runtimeOf = (id: string) => runtimes.find((runtime) => runtime.identifier === id);
  const device = (runtime: string, udid: string, name = "iPhone 17") => ({
    runtime,
    device: { udid, name },
  });
  const devices = [
    device("iOS-26-0", "OLD"),
    device("iOS-27-2", "NEW"),
    device("iOS-27-2", "PAD", "iPad"),
  ];

  it("reads xcodebuild's key=value list, trimming each part", () => {
    expect(parseDestination("platform=iOS Simulator, name=iPhone 17 ,OS=latest,")).toEqual({
      platform: "iOS Simulator",
      name: "iPhone 17",
      OS: "latest",
    });
  });

  it("matches by id first, else the newest runtime's device of that name and OS", () => {
    const match = (destination: string) =>
      matchDevice(parseDestination(destination), devices, runtimeOf)?.device.udid;
    expect(match("id=OLD,name=iPad")).toBe("OLD");
    expect(match("name=iPhone 17")).toBe("NEW");
    expect(match("name=iPhone 17,OS=latest")).toBe("NEW");
    expect(match("name=iPhone 17,OS=26.0")).toBe("OLD");
    expect(match("name=iPhone 17,OS=25.0")).toBeUndefined();
    expect(match("platform=iOS Simulator")).toBeUndefined();
  });
});
