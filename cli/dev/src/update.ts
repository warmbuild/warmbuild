import { createHash } from "node:crypto";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { Clock, Effect, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import type { DevPaths } from "./dev.ts";
import { releasesUrl } from "@warmbuild/core/environment-variables";
import { readJsonIfPresent, writeAtomic } from "@warmbuild/core/files";
import { binaryAsset } from "@warmbuild/core/program";
import { VERSION } from "@warmbuild/core/version";

// Self-update: the newest published release of the Action repository, checked the way install.sh
// checks it (the download against the SHA-256 published beside it), installed over the program in
// ~/.warmbuild/bin: the single binary for this Mac's architecture, or warmbuild.mjs when the CLI
// runs on node. The daemon notices the new program and restarts on it between builds.

export const DEFAULT_RELEASES = "https://github.com/warmbuild/action/releases";
// The daemon checks once a day: releases are rare, and GitHub rate-limits anonymous callers.
export const CHECK_EVERY_MS = 24 * 3600_000;
// A failed check (offline, GitHub down) is tried again sooner.
const RETRY_FAILED_CHECK_MS = 3600_000;
// GitHub answers the redirect quickly; a hung connection must not stall the daemon's loop.
const LATEST_TIMEOUT = "30 seconds";
// The gzipped binary is about 45 MB (the bundle 1.5 MB); this leaves room for a slow link.
const DOWNLOAD_TIMEOUT = "10 minutes";
// The installed bundle is read by node, not executed directly; the binary is executed.
const BUNDLE_MODE = 0o644;
const BINARY_MODE = 0o755;

export class UpdateError extends Schema.TaggedError<UpdateError>()("UpdateError", {
  message: Schema.String,
}) {}

export const releases: Effect.Effect<string> = Effect.map(
  releasesUrl,
  (url) => url ?? DEFAULT_RELEASES,
);

const VERSION_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)$/;

export const parseVersion = (version: string) => {
  const match = VERSION_PATTERN.exec(version.trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
};

// > 0 when a is newer than b; 0 when either is not a version.
export const compareVersions = (a: string, b: string) => {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return 0;
  const differing = left.findIndex((part, index) => part !== right[index]);
  return differing === -1 ? 0 : left[differing]! - right[differing]!;
};

const withUserAgent = HttpClientRequest.setHeader("user-agent", "warmbuild-cli");

const failure = (error: unknown) => {
  if (error instanceof UpdateError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new UpdateError({ message });
};

const RELEASE_TAG = /\/tag\/(v?\d+\.\d+\.\d+)$/;

// The newest release's version: GitHub redirects /releases/latest to /releases/tag/vX.Y.Z, so the
// redirect is read, not followed.
export const latestVersion = Effect.fn("latestVersion")(
  function* (releasesBase: string) {
    const client = yield* HttpClient.HttpClient;
    const request = HttpClientRequest.get(`${releasesBase}/latest`).pipe(withUserAgent);
    const response = yield* client
      .execute(request)
      .pipe(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }));
    const location = response.headers["location"] ?? "";
    const tag = RELEASE_TAG.exec(location)?.[1];
    if (!tag) {
      return yield* new UpdateError({
        message: `could not read the latest release (${response.status})`,
      });
    }
    return tag.replace(/^v/, "");
  },
  Effect.timeoutOrElse({
    duration: LATEST_TIMEOUT,
    orElse: () => Effect.fail(new UpdateError({ message: "the latest release timed out" })),
  }),
  Effect.mapError(failure),
);

const download = (url: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(HttpClientRequest.get(url).pipe(withUserAgent));
    if (response.status < 200 || response.status >= 300) {
      return yield* new UpdateError({ message: `could not download ${url} (${response.status})` });
    }
    return new Uint8Array(yield* response.arrayBuffer);
  }).pipe(
    Effect.timeoutOrElse({
      duration: DOWNLOAD_TIMEOUT,
      orElse: () => Effect.fail(new UpdateError({ message: `could not download ${url}` })),
    }),
  );

const UpdateStateSchema = Schema.Struct({
  checkedAt: Schema.Number,
  latest: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
});
export type UpdateState = typeof UpdateStateSchema.Type;

export const updateStatePath = (paths: DevPaths) => join(paths.home, "update.json");

export const readUpdateState = (paths: DevPaths) =>
  readJsonIfPresent(updateStatePath(paths), UpdateStateSchema);

const writeState = (paths: DevPaths, state: UpdateState) =>
  writeAtomic(updateStatePath(paths), JSON.stringify(state)).pipe(Effect.orDie);

export type UpdateResult =
  | { readonly kind: "current"; readonly version: string; readonly latest: string }
  | {
      readonly kind: "installed";
      readonly from: string;
      readonly to: string;
      readonly sha256: string;
    };

const SHA256 = /^[0-9a-f]{64}$/;

// The checksum published beside an asset, in `sha256sum` form.
const publishedChecksum = (base: string, asset: string) =>
  Effect.gen(function* () {
    const sums = new TextDecoder().decode(yield* download(`${base}/${asset}.sha256`));
    const expected = sums.trim().split(/\s+/)[0] ?? "";
    if (!SHA256.test(expected)) {
      return yield* new UpdateError({ message: "the published checksum is not a SHA-256" });
    }
    return expected;
  });

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

// What a release holds for this kind of install: the asset's name, and how its bytes become the
// installed program.
const releaseAsset = (paths: DevPaths) =>
  paths.kind === "binary"
    ? { name: binaryAsset(), mode: BINARY_MODE, unpack: gunzipSync }
    : { name: "warmbuild.mjs", mode: BUNDLE_MODE, unpack: (bytes: Uint8Array) => bytes };

const unpack = (asset: ReturnType<typeof releaseAsset>, bytes: Uint8Array) =>
  Effect.try({
    try: () => asset.unpack(bytes),
    catch: () => new UpdateError({ message: `${asset.name} is not a valid download` }),
  });

// Downloads, checks and installs `version`. Atomic: the running daemon keeps the file it loaded
// until it restarts, and a failed check installs nothing.
const install = (paths: DevPaths, releasesBase: string, version: string) =>
  Effect.gen(function* () {
    const base = `${releasesBase}/download/v${version}`;
    const asset = releaseAsset(paths);
    const expected = yield* publishedChecksum(base, asset.name);
    const downloaded = yield* download(`${base}/${asset.name}`);
    const actual = sha256(downloaded);
    if (actual !== expected) {
      return yield* new UpdateError({
        message:
          `checksum mismatch for ${asset.name} ${version} (expected ${expected}, got ` +
          `${actual}); nothing was installed`,
      });
    }
    const program = yield* unpack(asset, downloaded);
    yield* writeAtomic(paths.program, program, { mode: asset.mode }).pipe(
      Effect.mapError(failure),
    );
    return actual;
  });

export interface UpdateOptions {
  // The version running now (tests pretend to be older).
  readonly current?: string;
  readonly releases?: string;
}

// Installs the latest release when it is newer than the running one. The outcome, success or
// failure, is recorded for `updateDue` and `status`.
export const update = Effect.fn("update")(function* (paths: DevPaths, options: UpdateOptions = {}) {
  const releasesBase = options.releases ?? (yield* releases);
  const current = options.current ?? VERSION;
  const now = yield* Clock.currentTimeMillis;
  const attempt = Effect.gen(function* () {
    const latest = yield* latestVersion(releasesBase);
    if (compareVersions(latest, current) <= 0) {
      yield* writeState(paths, { checkedAt: now, latest });
      return { kind: "current", version: current, latest } satisfies UpdateResult;
    }
    const installed = yield* install(paths, releasesBase, latest);
    yield* writeState(paths, { checkedAt: now, latest });
    return {
      kind: "installed",
      from: current,
      to: latest,
      sha256: installed,
    } satisfies UpdateResult;
  });
  return yield* attempt.pipe(
    Effect.mapError(failure),
    Effect.tapError((error) => writeState(paths, { checkedAt: now, error: error.message })),
  );
});

// The daemon's once-a-day check.
export const updateDue = Effect.fn("updateDue")(function* (paths: DevPaths) {
  const now = yield* Clock.currentTimeMillis;
  const state = yield* readUpdateState(paths);
  if (!state || state.checkedAt > now) return true;
  const interval = state.error ? RETRY_FAILED_CHECK_MS : CHECK_EVERY_MS;
  return now - state.checkedAt >= interval;
});
