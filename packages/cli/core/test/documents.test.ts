import { describe, expect, it } from "@effect/vitest";
import { jsonDocument, yamlDocument } from "../src/documents.ts";

describe("yamlDocument", () => {
  it("reads a mapping", () => {
    expect(yamlDocument("name: App\ntargets:\n  App: {}\n")).toEqual({
      name: "App",
      targets: { App: {} },
    });
  });

  it("reads YAML that does not parse as no document", () => {
    expect(yamlDocument("name: [unclosed")).toBeUndefined();
  });
});

describe("jsonDocument", () => {
  it("reads any JSON value", () => {
    expect(jsonDocument('{"a":[1,2]}')).toEqual({ a: [1, 2] });
    expect(jsonDocument("3")).toBe(3);
  });

  it("reads JSON that does not parse as no document", () => {
    expect(jsonDocument("{not json")).toBeUndefined();
  });
});
