import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { devPaths } from "../../src/dev.ts";
import { compareVersions, readUpdateState, update, updateDue } from "../../src/update/update.ts";
import { temp } from "../doctor/fixtures.ts";

describe("self-update", () => {
  const releaseOf = (
    version: string,
    asset: string,
    body: string | Uint8Array,
    checksumOf: string | Uint8Array = body,
  ) => {
    const files = new Map<string, string | Uint8Array>([
      [`/r/download/v${version}/${asset}`, body],
      [
        `/r/download/v${version}/${asset}.sha256`,
        `${createHash("sha256").update(checksumOf).digest("hex")}  ${asset}\n`,
      ],
    ]);
    return (async (input: string | URL | Request) => {
      const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
      if (path === "/r/latest")
        return new Response(null, {
          status: 302,
          headers: { location: `https://example.test/r/tag/v${version}` },
        });
      const body = files.get(path);
      return new Response(body ?? "", { status: body === undefined ? 404 : 200 });
    }) as typeof fetch;
  };
  const release = (version: string, bundle: string, checksumOf = bundle) =>
    releaseOf(version, "warmbuild.mjs", bundle, checksumOf);

  const answering = (fetchImpl: typeof fetch) =>
    Effect.provide(
      FetchHttpClient.layer.pipe(
        Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetchImpl)),
        Layer.provideMerge(NodeServices.layer),
      ),
    );

  const releases = "https://example.test/r";

  it.live("installs a newer release after checking its SHA-256, and nothing otherwise", () =>
    Effect.gen(function* () {
      const paths = devPaths(temp());
      mkdirSync(paths.bin, { recursive: true });
      writeFileSync(paths.program, "old");
      expect(
        yield* update(paths, { current: "1.10.0", releases }).pipe(
          answering(release("1.10.0", "same")),
        ),
      ).toEqual({ kind: "current", version: "1.10.0", latest: "1.10.0" });
      expect(readFileSync(paths.program, "utf8")).toBe("old");
      const mismatch = yield* Effect.flip(
        update(paths, { current: "1.10.0", releases }).pipe(
          answering(release("1.11.0", "evil", "good")),
        ),
      );
      expect(mismatch.message).toContain("checksum mismatch");
      expect(readFileSync(paths.program, "utf8")).toBe("old");
      expect((yield* readUpdateState(paths).pipe(answering(fetch)))?.error).toContain(
        "checksum mismatch",
      );
      expect(
        yield* update(paths, { current: "1.10.0", releases }).pipe(
          answering(release("1.11.0", "new")),
        ),
      ).toMatchObject({ kind: "installed", from: "1.10.0", to: "1.11.0" });
      expect(readFileSync(paths.program, "utf8")).toBe("new");
      expect(statSync(paths.program).mode & 0o777).toBe(0o644);
      expect(
        (yield* update(paths, { current: "1.11.0", releases }).pipe(
          answering(release("1.10.0", "older")),
        )).kind,
      ).toBe("current");
    }),
  );

  it.live("updates the single binary from this architecture's gzipped asset", () =>
    Effect.gen(function* () {
      const paths = devPaths(temp(), "binary");
      mkdirSync(paths.bin, { recursive: true });
      writeFileSync(paths.program, "old binary");
      const asset = `warmbuild-darwin-${process.arch}.gz`;
      const gzipped = gzipSync("new binary");
      expect(
        yield* update(paths, { current: "1.10.0", releases }).pipe(
          answering(releaseOf("1.11.0", asset, gzipped)),
        ),
      ).toMatchObject({ kind: "installed", to: "1.11.0" });
      expect(readFileSync(paths.program, "utf8")).toBe("new binary");
      expect(statSync(paths.program).mode & 0o777).toBe(0o755);
      const broken = yield* Effect.flip(
        update(paths, { current: "1.11.0", releases }).pipe(
          answering(releaseOf("1.12.0", asset, "not gzip")),
        ),
      );
      expect(broken.message).toContain("is not a valid download");
      expect(readFileSync(paths.program, "utf8")).toBe("new binary");
    }),
  );

  it.effect("checks once a day, an hour after a failure", () =>
    Effect.gen(function* () {
      const paths = devPaths(temp());
      yield* TestClock.setTime(1_000);
      expect(yield* updateDue(paths)).toBe(true);
      yield* update(paths, { current: "1.0.0", releases }).pipe(answering(release("1.0.0", "x")));
      yield* TestClock.setTime(1_000 + 3600_000);
      expect(yield* updateDue(paths)).toBe(false);
      yield* TestClock.setTime(1_000 + 24 * 3600_000);
      expect(yield* updateDue(paths)).toBe(true);
      yield* TestClock.setTime(1_000);
      const serverError = (async () => new Response("", { status: 500 })) as typeof fetch;
      yield* Effect.ignore(
        update(paths, { current: "1.0.0", releases }).pipe(answering(serverError)),
      );
      yield* TestClock.setTime(1_000 + 3600_000);
      expect(yield* updateDue(paths)).toBe(true);
      expect(compareVersions("1.10.0", "1.9.1")).toBeGreaterThan(0);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
