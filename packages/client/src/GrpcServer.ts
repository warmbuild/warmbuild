import { createHash } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import * as grpc from "@grpc/grpc-js";
import * as loader from "@grpc/proto-loader";
import { Context, Effect, Layer } from "effect";
import { Cas } from "./Cas.ts";
import { LocalStore } from "./LocalStore.ts";
import { Stats } from "./Stats.ts";

const LOAD_OPTIONS = { keepCase: false, longs: String, enums: Number, defaults: true, oneofs: true } as const;

// Payloads above this go back as files when Xcode allows it; gRPC messages stay small.
const FILE_THRESHOLD = 1 << 20;

const Outcome = { Error: 0, NotFound: 1, Success: 2 } as const;

interface CasBytes {
  readonly contents?: "data" | "filePath";
  readonly data?: Uint8Array;
  readonly filePath?: string;
}

type Callback = (error: grpc.ServiceError | null, value?: unknown) => void;
type Call = { readonly request: any };

// The bundle carries the protos (build.mjs defines __WARMBUILD_PROTOS__), so warmbuild.mjs works as
// a single downloaded file; proto-loader wants a path, so they are written to a temp directory
// named after their content. From source, the files next to this module are used.
declare const __WARMBUILD_PROTOS__: Record<string, string> | undefined;

export const protoPath = (file: string) => {
  const embedded = typeof __WARMBUILD_PROTOS__ === "undefined" ? undefined : __WARMBUILD_PROTOS__[file];
  if (embedded === undefined) return fileURLToPath(new URL(`./protos/${file}`, import.meta.url));
  const dir = join(tmpdir(), `warmbuild-protos-${createHash("sha256").update(embedded).digest("hex").slice(0, 16)}`);
  const path = join(dir, file);
  if (!existsSync(path)) {
    mkdirSync(dir, { recursive: true });
    const temp = `${path}.${process.pid}.tmp`;
    writeFileSync(temp, embedded);
    renameSync(temp, path);
  }
  return path;
};

export const loadServices = () => {
  const load = (file: string) => grpc.loadPackageDefinition(loader.loadSync(protoPath(file), LOAD_OPTIONS)) as any;
  return {
    cas: load("compilation_caching_cas.proto").compilation_cache_service.cas.v1,
    kv: load("compilation_caching_kv.proto").compilation_cache_service.keyvalue.v1,
  };
};

const bytesOf = (b: CasBytes | undefined) =>
  Effect.promise(async () => {
    if (b?.contents === "filePath" && b.filePath) return new Uint8Array(await readFile(b.filePath));
    return b?.data ? new Uint8Array(b.data) : new Uint8Array(0);
  });

export class GrpcServer extends Context.Service<GrpcServer, { readonly address: string }>()("warmbuild/GrpcServer") {
  // Serves `socket` and each of `tagged` (socket → tag), whose key lookups are also counted by tag.
  static readonly layer = (socket: string, tagged: ReadonlyMap<string, string> = new Map()) =>
    Layer.effect(
      GrpcServer,
      Effect.gen(function* () {
        const cas = yield* Cas;
        const local = yield* LocalStore;
        const stats = yield* Stats;
        const context = yield* Effect.context<never>();
        const services = loadServices();

        const handle =
          <A>(name: string, effect: (call: Call) => Effect.Effect<A>, onError: (description: string) => unknown) =>
          (call: Call, callback: Callback) => {
            Effect.runPromiseWith(context)(effect(call)).then(
              (value) => callback(null, value),
              (e) => {
                stats.add("errors");
                callback(null, onError(`${name}: ${String(e?.message ?? e)}`));
              },
            );
          };

        const reply = (blob: Uint8Array, writeToDisk: boolean) =>
          writeToDisk && blob.length > FILE_THRESHOLD
            ? local.writeOut(blob).pipe(Effect.map((filePath) => ({ filePath })))
            : Effect.succeed({ data: blob });

        const casService = {
          Put: handle(
            "Put",
            (call) =>
              Effect.gen(function* () {
                const blob = yield* bytesOf(call.request.data?.blob);
                const refs = (call.request.data?.references ?? []).map((r: { id: Uint8Array }) => new Uint8Array(r.id));
                return { casId: { id: yield* cas.put(refs, blob) } };
              }),
            (description) => ({ error: { description } }),
          ),
          Save: handle(
            "Save",
            (call) =>
              Effect.gen(function* () {
                const blob = yield* bytesOf(call.request.data?.blob);
                return { casId: { id: yield* cas.put([], blob) } };
              }),
            (description) => ({ error: { description } }),
          ),
          Get: handle(
            "Get",
            (call) =>
              Effect.gen(function* () {
                const found = yield* cas.get(new Uint8Array(call.request.casId?.id ?? []));
                if (!found) return { outcome: Outcome.NotFound };
                return {
                  outcome: Outcome.Success,
                  data: {
                    blob: yield* reply(found.blob, call.request.writeToDisk),
                    references: found.refs.map((id) => ({ id })),
                  },
                };
              }),
            (description) => ({ outcome: Outcome.Error, error: { description } }),
          ),
          Load: handle(
            "Load",
            (call) =>
              Effect.gen(function* () {
                const found = yield* cas.get(new Uint8Array(call.request.casId?.id ?? []));
                if (!found) return { outcome: Outcome.NotFound };
                return { outcome: Outcome.Success, data: { blob: yield* reply(found.blob, call.request.writeToDisk) } };
              }),
            (description) => ({ outcome: Outcome.Error, error: { description } }),
          ),
        };

        const kvService = (tag: string | undefined) => ({
          GetValue: handle(
            "GetValue",
            (call) =>
              Effect.gen(function* () {
                const value = yield* cas.getKv(new Uint8Array(call.request.key ?? []));
                if (tag !== undefined) stats.lookup(tag, value !== undefined);
                if (!value) return { outcome: Outcome.NotFound };
                return { outcome: Outcome.Success, value: { entries: Object.fromEntries(value) } };
              }),
            (description) => ({ outcome: Outcome.Error, error: { description } }),
          ),
          PutValue: handle(
            "PutValue",
            (call) =>
              Effect.gen(function* () {
                const entries = Object.entries((call.request.value?.entries ?? {}) as Record<string, Uint8Array>);
                yield* cas.putKv(new Uint8Array(call.request.key ?? []), new Map(entries.map(([k, v]) => [k, new Uint8Array(v)])));
                return {};
              }),
            (description) => ({ error: { description } }),
          ),
        });

        const listen = (path: string, tag: string | undefined) =>
          Effect.acquireRelease(
            Effect.callback<grpc.Server, Error>((resume) => {
              const server = new grpc.Server({ "grpc.max_receive_message_length": -1, "grpc.max_send_message_length": -1 });
              server.addService(services.cas.CASDBService.service, casService);
              server.addService(services.kv.KeyValueDB.service, kvService(tag));
              if (existsSync(path)) rmSync(path);
              mkdirSync(dirname(path), { recursive: true });
              server.bindAsync(`unix://${path}`, grpc.ServerCredentials.createInsecure(), (err) =>
                resume(err ? Effect.fail(err) : Effect.succeed(server)),
              );
            }),
            (server) =>
              Effect.callback<void>((resume) => {
                // Xcode may keep its connection open; give calls in flight a moment, then close.
                const force = setTimeout(() => server.forceShutdown(), 2000);
                server.tryShutdown(() => {
                  clearTimeout(force);
                  resume(Effect.void);
                });
              }),
          ).pipe(Effect.orDie);
        const address = `unix://${socket}`;
        yield* listen(socket, undefined);
        // A tagged socket that cannot be bound only loses its counts: its builds fall back to `socket`
        // when the xcconfig drops it.
        for (const [path, tag] of tagged) yield* listen(path, tag).pipe(Effect.catchCause(() => Effect.void));
        return { address };
      }),
    );
}
