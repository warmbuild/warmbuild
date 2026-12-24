import { describe, expect, it } from "@effect/vitest";
import {
  defaultWindow,
  nextWindowStart,
  parseWindow,
  windowOrDefault,
  windowStartAt,
  windowText,
} from "../../src/prewarm/window.ts";

const at = (day: number, hours: number, minutes = 0) =>
  new Date(2026, 11, day, hours, minutes).getTime();

describe("prewarm window", () => {
  it("parses HH:MM-HH:MM and rejects anything else", () => {
    expect(parseWindow("04:30-08:00")).toEqual({ fromMinutes: 270, untilMinutes: 480 });
    expect(parseWindow(" 4:30 - 8:00 ")).toEqual({ fromMinutes: 270, untilMinutes: 480 });
    expect(parseWindow("25:00-08:00")).toBeUndefined();
    expect(parseWindow("05:00-05:00")).toBeUndefined();
    expect(parseWindow("early")).toBeUndefined();
    expect(windowOrDefault("nonsense")).toEqual(defaultWindow);
    expect(windowText(defaultWindow)).toBe("05:00-09:00");
  });

  it("finds the start of the window the time is in, and none outside it", () => {
    expect(windowStartAt(defaultWindow, at(24, 5))).toBe(at(24, 5));
    expect(windowStartAt(defaultWindow, at(24, 8, 59))).toBe(at(24, 5));
    expect(windowStartAt(defaultWindow, at(24, 9))).toBeUndefined();
    expect(windowStartAt(defaultWindow, at(24, 4, 59))).toBeUndefined();
  });

  it("runs a window that ends before it starts past midnight", () => {
    const night = parseWindow("23:00-03:00")!;
    expect(windowStartAt(night, at(24, 23, 30))).toBe(at(24, 23));
    expect(windowStartAt(night, at(25, 2))).toBe(at(24, 23));
    expect(windowStartAt(night, at(25, 3))).toBeUndefined();
  });

  it("names the next start: later today, else tomorrow", () => {
    expect(nextWindowStart(defaultWindow, at(24, 4))).toBe(at(24, 5));
    expect(nextWindowStart(defaultWindow, at(24, 6))).toBe(at(25, 5));
  });
});
