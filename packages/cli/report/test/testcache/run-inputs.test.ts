import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer, Option } from "effect";
import { cacheUrl, DEFAULT_URL } from "@warmbuild/testcache/earlier-passes";
import { FULL_RUN_TOKEN } from "@warmbuild/testcache/plan";
import { whyCachingIsOff } from "@warmbuild/testcache/workflow-event";

const withEnvironment = (variables: Record<string, string>) =>
  Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnvRecord(variables)));

const eventFile = (event: unknown) => {
  const path = join(mkdtempSync(join(tmpdir(), "wb-event-")), "event.json");
  writeFileSync(path, JSON.stringify(event));
  return path;
};

describe("the cache URL", () => {
  it.effect("is the flag, then WARMBUILD_URL, then the default", () =>
    Effect.gen(function* () {
      const fromFlag = yield* cacheUrl(Option.some("https://flag.example"));
      const fromVariable = yield* cacheUrl(Option.none());
      const fromEmptyFlag = yield* cacheUrl(Option.some(""));
      expect(fromFlag).toBe("https://flag.example");
      expect(fromVariable).toBe("https://variable.example");
      expect(fromEmptyFlag).toBe("https://variable.example");
    }).pipe(Effect.provide(withEnvironment({ WARMBUILD_URL: "https://variable.example" }))),
  );

  it.effect("falls back to the hosted cache", () =>
    Effect.gen(function* () {
      const url = yield* cacheUrl(Option.none());
      expect(url).toBe(DEFAULT_URL);
    }).pipe(Effect.provide(withEnvironment({}))),
  );
});

describe("why caching is off", () => {
  it.effect("is the given reason when turned off, without reading the event", () =>
    Effect.gen(function* () {
      const why = yield* whyCachingIsOff(true, "cache-tests is false");
      expect(why).toBe("cache-tests is false");
    }).pipe(Effect.provide(withEnvironment({ GITHUB_EVENT_PATH: "/no/such/event.json" }))),
  );

  it.effect("is a full run asked for in the commit message", () =>
    Effect.gen(function* () {
      const why = yield* whyCachingIsOff(false, "cache-tests is false");
      expect(why).toBe(`${FULL_RUN_TOKEN} asked for every test`);
    }).pipe(
      Effect.provide(
        withEnvironment({
          GITHUB_EVENT_PATH: eventFile({ head_commit: { message: `fix ${FULL_RUN_TOKEN}` } }),
        }),
      ),
    ),
  );

  it.effect("is nothing without an event", () =>
    Effect.gen(function* () {
      const why = yield* whyCachingIsOff(false, "cache-tests is false");
      expect(why).toBeNull();
    }).pipe(Effect.provide(withEnvironment({}))),
  );
});
