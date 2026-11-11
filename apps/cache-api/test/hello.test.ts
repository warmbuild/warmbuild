import { exports } from "cloudflare:workers";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

describe("cache-api", () => {
  it.effect("answers its health check", () =>
    Effect.gen(function* () {
      const response = yield* Effect.promise(() => exports.default.fetch("http://x/"));
      expect(response.status).toBe(200);
    }),
  );
});
