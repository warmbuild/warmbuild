import { describe, expect, it } from "@effect/vitest";
import { namedObjectIds, sha256 } from "../src/cas-keys.ts";
import { text, xcodeValue } from "./cas-harness.ts";

describe("client store", () => {
  it("finds the object ids inside the value Xcode stores", () => {
    const ids = [sha256("one"), sha256("two")];
    expect(namedObjectIds(xcodeValue(ids))).toEqual(ids);
    expect(namedObjectIds(ids[0]!)).toEqual([ids[0]]);
    expect(namedObjectIds(text("not an id"))).toEqual([]);
  });

  it("takes no more object ids from one value than a compile leaves", () => {
    const field = [0x12, 32, ...new Uint8Array(32).fill(5)];
    const value = new Uint8Array(Array.from({ length: 1000 }, () => field).flat());
    expect(namedObjectIds(value).length).toBe(256);
  });
});
