import { createHash } from "node:crypto";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { Clock, Effect, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import type { DevPaths } from "../dev.ts";
import { releasesUrl } from "@warmbuild/core/environment-variables";
import { readJsonIfPresent, writeAtomic } from "@warmbuild/core/files";
import { binaryAsset } from "@warmbuild/core/process/program";
import { VERSION } from "@warmbuild/core/version";
import { nixStoreProgram } from "./nix-store.ts";

export const DEFAULT_RELEASES = "https://github.com/warmbuild/action/releases";
export const CHECK_EVERY_MS = 24 * 3600_000;
const RETRY_FAILED_CHECK_MS = 3600_000;
const LATEST_TIMEOUT = "30 seconds";
const DOWNLOAD_TIMEOUT = "10 minutes";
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

// GitHub redirects /releases/latest to /releases/tag/vX.Y.Z, so the redirect is read, not
// followed.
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

const fetchBytes = Effect.fnUntraced(function* (url: string) {
  const client = yield* HttpClient.HttpClient;
  const response = yield* client.execute(HttpClientRequest.get(url).pipe(withUserAgent));
  if (response.status < 200 || response.status >= 300) {
    return yield* new UpdateError({ message: `could not download ${url} (${response.status})` });
  }
  const body = yield* response.arrayBuffer;
  return new Uint8Array(body);
});

const download = (url: string) =>
  fetchBytes(url).pipe(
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
  | { readonly kind: "nix"; readonly version: string; readonly program: string }
  | {
      readonly kind: "installed";
      readonly from: string;
      readonly to: string;
      readonly sha256: string;
    };

const SHA256 = /^[0-9a-f]{64}$/;

const publishedChecksum = Effect.fnUntraced(function* (base: string, asset: string) {
  const sumsFile = yield* download(`${base}/${asset}.sha256`);
  const sums = new TextDecoder().decode(sumsFile);
  const expected = sums.trim().split(/\s+/)[0] ?? "";
  if (!SHA256.test(expected)) {
    return yield* new UpdateError({ message: "the published checksum is not a SHA-256" });
  }
  return expected;
});

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

const releaseAsset = (paths: DevPaths) =>
  paths.kind === "binary"
    ? { name: binaryAsset(), mode: BINARY_MODE, unpack: gunzipSync }
    : { name: "warmbuild.mjs", mode: BUNDLE_MODE, unpack: (bytes: Uint8Array) => bytes };

const unpack = (asset: ReturnType<typeof releaseAsset>, bytes: Uint8Array) =>
  Effect.try({
    try: () => asset.unpack(bytes),
    catch: () => new UpdateError({ message: `${asset.name} is not a valid download` }),
  });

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
    yield* writeAtomic(paths.program, program, { mode: asset.mode }).pipe(Effect.mapError(failure));
    return actual;
  });

export interface UpdateOptions {
  readonly current?: string;
  readonly releases?: string;
  readonly program?: string | undefined;
}

interface UpdateAttempt {
  readonly paths: DevPaths;
  readonly releasesBase: string;
  readonly current: string;
  readonly now: number;
}

const installNewer = Effect.fnUntraced(function* (attempt: UpdateAttempt) {
  const { paths, releasesBase, current, now } = attempt;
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

export const update = Effect.fn("update")(function* (paths: DevPaths, options: UpdateOptions = {}) {
  const current = options.current ?? VERSION;
  const storeProgram = yield* nixStoreProgram(options.program);
  if (storeProgram) {
    return { kind: "nix", version: current, program: storeProgram } satisfies UpdateResult;
  }
  const releasesBase = options.releases ?? (yield* releases);
  const now = yield* Clock.currentTimeMillis;
  const attempt = installNewer({ paths, releasesBase, current, now });
  return yield* attempt.pipe(
    Effect.mapError(failure),
    Effect.tapError((error) => writeState(paths, { checkedAt: now, error: error.message })),
  );
});

export const updateDue = Effect.fn("updateDue")(function* (paths: DevPaths) {
  const now = yield* Clock.currentTimeMillis;
  const state = yield* readUpdateState(paths);
  if (!state || state.checkedAt > now) return true;
  const interval = state.error ? RETRY_FAILED_CHECK_MS : CHECK_EVERY_MS;
  return now - state.checkedAt >= interval;
});
