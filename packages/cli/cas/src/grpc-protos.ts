import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import * as grpc from "@grpc/grpc-js";
import * as loader from "@grpc/proto-loader";
import { Effect, Path } from "effect";
import { exists, writeAtomic } from "@warmbuild/core/files";

const LOAD_OPTIONS = {
  keepCase: false,
  longs: String,
  enums: Number,
  defaults: true,
  oneofs: true,
} as const;

// apps/cli's vite.config.ts embeds the protos in the bundle; proto-loader wants a path, so they
// are written to a temp directory named after their content.
declare const __WARMBUILD_PROTOS__: Record<string, string> | undefined;

const PROTO_DIRECTORY_HASH_LENGTH = 16;

const embeddedProto = (file: string) =>
  typeof __WARMBUILD_PROTOS__ === "undefined" ? undefined : __WARMBUILD_PROTOS__[file];

const protoDirectory = (contents: string) => {
  const hash = createHash("sha256").update(contents).digest("hex");
  return `warmbuild-protos-${hash.slice(0, PROTO_DIRECTORY_HASH_LENGTH)}`;
};

export const protoPath = Effect.fn("protoPath")(function* (file: string) {
  const embedded = embeddedProto(file);
  if (embedded === undefined) return fileURLToPath(new URL(`./protos/${file}`, import.meta.url));
  const paths = yield* Path.Path;
  const path = paths.join(tmpdir(), protoDirectory(embedded), file);
  const present = yield* exists(path);
  if (!present) yield* writeAtomic(path, embedded);
  return path;
}, Effect.orDie);

const loadProto = Effect.fn("loadProto")(function* (file: string) {
  const path = yield* protoPath(file);
  return grpc.loadPackageDefinition(loader.loadSync(path, LOAD_OPTIONS)) as any;
});

export const loadServices = Effect.gen(function* () {
  const cas = yield* loadProto("compilation_caching_cas.proto");
  const kv = yield* loadProto("compilation_caching_kv.proto");
  return {
    cas: cas.compilation_cache_service.cas.v1,
    kv: kv.compilation_cache_service.keyvalue.v1,
  };
});
