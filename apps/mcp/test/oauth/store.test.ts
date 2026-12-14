import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { oauthKvNamespace } from "../../src/oauth/kv-namespace.ts";
import { TestServices, testEnv } from "../helpers.ts";

const purgeTestKeys = async () => {
  const rows = await testEnv.DB.prepare(
    "SELECT key FROM mcp_oauth WHERE key LIKE 'purge:%' ORDER BY key",
  ).all<{ key: string }>();
  return rows.results.map((row) => row.key);
};

describe("the OAuth provider's store in D1", () => {
  const kv = oauthKvNamespace((effect) =>
    Effect.runPromise(effect.pipe(Effect.provide(TestServices))),
  );

  it("gets text and JSON, overwrites, deletes, and hides expired keys", async () => {
    await kv.put("client:a", JSON.stringify({ n: 1 }));
    expect(await kv.get("client:a", { type: "json" })).toEqual({ n: 1 });
    await kv.put("client:a", "plain");
    expect(await kv.get("client:a")).toBe("plain");
    await kv.delete("client:a");
    expect(await kv.get("client:a")).toBeNull();
    await kv.put("token:old", "x", { expiration: Math.floor(Date.now() / 1000) - 1 });
    await kv.put("token:new", "y", { expirationTtl: 60 });
    expect(await kv.get("token:old")).toBeNull();
    expect(await kv.get("token:new")).toBe("y");
  });

  it("lists by prefix in pages, with metadata", async () => {
    for (const k of ["grant:1:a", "grant:1:b", "grant:1:c", "grant:2:a", "grantx"])
      await kv.put(k, "{}", { metadata: { k } });
    const first = await kv.list({ prefix: "grant:1:", limit: 2 });
    expect(first.keys.map((k) => k.name)).toEqual(["grant:1:a", "grant:1:b"]);
    expect(first.list_complete).toBe(false);
    const rest = await kv.list({
      prefix: "grant:1:",
      cursor: (first as { cursor: string }).cursor,
    });
    expect(rest.keys).toEqual([{ name: "grant:1:c", metadata: { k: "grant:1:c" } }]);
    expect(rest.list_complete).toBe(true);
    expect((await kv.list({ prefix: "grant:" })).keys).toHaveLength(4);
  });

  it("deletes expired rows on the next write", async () => {
    await kv.put("purge:old", "x", { expiration: Math.floor(Date.now() / 1000) - 1 });
    expect(await purgeTestKeys()).toEqual(["purge:old"]);
    await kv.put("purge:new", "y");
    expect(await purgeTestKeys()).toEqual(["purge:new"]);
  });
});
