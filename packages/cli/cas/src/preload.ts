import { Protocol } from "@warmbuild/api";
import { Effect, FileSystem, Schema } from "effect";
import { Cas } from "./cas.ts";
import { sha256 } from "./cas-keys.ts";
import {
  buildName,
  githubBaseRef,
  githubEventPath,
  githubJob,
  githubRef,
  githubRepository,
  githubWorkflow,
  preloadKeysFile,
} from "@warmbuild/core/environment-variables";

// A list's key is made of names anyone can guess: the API keeps lists per repository (Op.GetList,
// Op.PutList), so it, not the key, decides who reads one.

const LIST_FIELD = "keys";
const LIST_VERSION = "warmbuild preload 2";
const MAX_LISTED_KEYS = 200_000;

interface Build {
  readonly repository: string;
  readonly workflow: string;
  readonly name: string;
}

export const listKey = (build: Build, ref: string) =>
  sha256(JSON.stringify([LIST_VERSION, build.repository, build.workflow, build.name, ref]));

export const encodeList = (hashedKeys: ReadonlyArray<Uint8Array>) => {
  const joined = new Uint8Array(hashedKeys.length * Protocol.KEY_BYTES);
  hashedKeys.forEach((key, index) => joined.set(key, index * Protocol.KEY_BYTES));
  return Protocol.encodeKv(new Map([[LIST_FIELD, joined]]));
};

export const decodeList = (entry: Uint8Array): ReadonlyArray<Uint8Array> => {
  const joined = Protocol.decodeKv(entry).get(LIST_FIELD);
  if (!joined || joined.length % Protocol.KEY_BYTES !== 0) return [];
  const count = Math.min(joined.length / Protocol.KEY_BYTES, MAX_LISTED_KEYS);
  return Array.from({ length: count }, (_, index) =>
    joined.subarray(index * Protocol.KEY_BYTES, (index + 1) * Protocol.KEY_BYTES),
  );
};

const EventPayload = Schema.Struct({
  repository: Schema.optional(Schema.Struct({ default_branch: Schema.optional(Schema.String) })),
});

const defaultBranchRef = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* githubEventPath;
  if (path === undefined) return undefined;
  const text = yield* fileSystem.readFileString(path);
  const payload = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(EventPayload))(text);
  const branch = payload.repository?.default_branch;
  return branch === undefined ? undefined : `refs/heads/${branch}`;
}).pipe(Effect.orElseSucceed(() => undefined));

const buildAndRefs = Effect.gen(function* () {
  const repository = yield* githubRepository;
  const workflow = yield* githubWorkflow;
  const named = yield* buildName;
  const name = named ?? (yield* githubJob);
  const ref = yield* githubRef;
  if (!repository || !workflow || !name || !ref) return undefined;
  const base = yield* githubBaseRef;
  const defaultRef = yield* defaultBranchRef;
  const candidates = [ref, base ? `refs/heads/${base}` : undefined, defaultRef];
  const refs = [...new Set(candidates.filter((candidate) => candidate !== undefined))];
  return { build: { repository, workflow, name }, ref, refs };
});

const firstList = (build: Build, refs: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const cas = yield* Cas;
    for (const ref of refs) {
      const entry = yield* cas.readList(listKey(build, ref));
      if (entry) return { ref, keys: decodeList(entry) };
    }
    return undefined;
  });

export const preloadLastBuild = Effect.gen(function* () {
  const cas = yield* Cas;
  const found = yield* buildAndRefs;
  if (!found) return;
  const list = yield* firstList(found.build, found.refs);
  if (!list) return yield* Effect.logInfo("warmbuild: no earlier build to preload");
  yield* Effect.logInfo(`warmbuild: preloading ${list.keys.length} entries of ${list.ref}`);
  yield* cas.preload(list.keys);
  yield* Effect.logInfo("warmbuild: preload done");
}).pipe(Effect.catchCause((cause) => Effect.logDebug(cause)));

const HEX_KEY = /^[0-9a-f]{64}$/;

export const preloadListedKeys = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const cas = yield* Cas;
  const path = yield* preloadKeysFile;
  if (path === undefined) return;
  const text = yield* fileSystem.readFileString(path);
  const lines = text.split("\n");
  const keys = lines.filter((line) => HEX_KEY.test(line)).map(Protocol.fromHex);
  yield* Effect.logInfo(`warmbuild: preloading ${keys.length} listed entries`);
  yield* cas.preload(keys);
  yield* Effect.logInfo("warmbuild: preload of the listed entries done");
}).pipe(Effect.catchCause((cause) => Effect.logDebug(cause)));

export const rememberBuild = Effect.gen(function* () {
  const cas = yield* Cas;
  const found = yield* buildAndRefs;
  const keys = cas.usedKeys();
  if (!found || keys.length === 0) return;
  yield* cas.writeList(listKey(found.build, found.ref), encodeList(keys));
}).pipe(Effect.catchCause((cause) => Effect.logDebug(cause)));
