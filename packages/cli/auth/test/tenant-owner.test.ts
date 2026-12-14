import { describe, expect, it } from "@effect/vitest";
import { tenantOwningCheckouts } from "../src/tenant-owner.ts";

describe("the account that owns the checkouts", () => {
  it("is the one offered account owning a repository, compared without case", () => {
    expect(tenantOwningCheckouts(["acme", "me"], ["ACME/app"])).toEqual({
      tenant: "acme",
      repository: "ACME/app",
    });
    expect(tenantOwningCheckouts(["acme", "me"], ["acme/app", "acme/site"])?.tenant).toBe("acme");
  });

  it("is none when no repository, no owner or several owners are offered", () => {
    expect(tenantOwningCheckouts(["acme", "me"], [])).toBeUndefined();
    expect(tenantOwningCheckouts(["acme", "me"], ["someone/app"])).toBeUndefined();
    expect(tenantOwningCheckouts(["acme", "me"], ["acme/app", "me/tools"])).toBeUndefined();
  });
});
