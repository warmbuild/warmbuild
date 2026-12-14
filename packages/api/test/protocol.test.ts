import { describe, expect, it } from "@effect/vitest";
import { ProtocolError } from "../src/protocol-bytes.ts";
import { equalBytes, fromHex, toHex } from "../src/protocol.ts";

describe("bytes", () => {
  it("compares bytes by length and content", () => {
    expect(equalBytes(Uint8Array.of(1, 2, 3), Uint8Array.of(1, 2, 3))).toBe(true);
    expect(equalBytes(Uint8Array.of(1, 2, 3), Uint8Array.of(1, 2, 4))).toBe(false);
    expect(equalBytes(Uint8Array.of(1, 2), Uint8Array.of(1, 2, 3))).toBe(false);
    expect(equalBytes(new Uint8Array(0), new Uint8Array(0))).toBe(true);
  });

  it("round-trips hex and rejects anything else", () => {
    expect(toHex(Uint8Array.of(0, 15, 255))).toBe("000fff");
    expect(fromHex("000fff")).toEqual(Uint8Array.of(0, 15, 255));
    expect(() => fromHex("0")).toThrow(ProtocolError);
    expect(() => fromHex("zz")).toThrow(ProtocolError);
  });
});
