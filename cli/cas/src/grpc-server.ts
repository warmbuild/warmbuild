import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import * as grpc from "@grpc/grpc-js";
import * as loader from "@grpc/proto-loader";
import { Context, Effect, FileSystem, Layer, Path } from "effect";
import { Cas } from "./cas.ts";
import { exists, writeAtomic } from "@warmbuild/core/files";
import { LocalStore } from "./local-store.ts";
import { Stats } from "./stats.ts";

const LOAD_OPTIONS = {
  keepCase: false,
  longs: String,
  enums: Number,
  defaults: true,
  oneofs: true,
} as const;

// Payloads above this go back as files when Xcode allows it; gRPC messages stay small.
const FILE_THRESHOLD = 1 << 20;
// Xcode may keep its connection open at shutdown: calls in flight get this long, then it closes.
const SHUTDOWN_GRACE_MS = 2000;
// Xcode sends and asks for objects of any size.
const SERVER_OPTIONS = {
  "grpc.max_receive_message_length": -1,
  "grpc.max_send_message_length": -1,
};

const Outcome = { Error: 0, NotFound: 1, Success: 2 } as const;

interface CasBytes {
  readonly contents?: "data" | "filePath";
  readonly data?: Uint8Array;
  readonly filePath?: string;
}

type Callback = (error: grpc.ServiceError | null, value?: unknown) => void;
// proto-loader's messages are untyped.
type Call = { readonly request: any };
type Handler = (call: Call, callback: Callback) => void;

// The bundle carries the protos (build.mjs defines __WARMBUILD_PROTOS__), so warmbuild.mjs works
// as a single downloaded file; proto-loader wants a path, so they are written to a temp directory
// named after their content. From source, the files next to this module are used.
declare const __WARMBUILD_PROTOS__: Record<string, string> | undefined;

const embeddedProto = (file: string) =>
  typeof __WARMBUILD_PROTOS__ === "undefined" ? undefined : __WARMBUILD_PROTOS__[file];

// The temp directory is named by the first 16 hex digits of the content hash: unique enough for
// the few versions on one machine, short enough for readable paths.
const PROTO_DIRECTORY_HASH_LENGTH = 16;

const protoDirectory = (contents: string) => {
  const hash = createHash("sha256").update(contents).digest("hex");
  return `warmbuild-protos-${hash.slice(0, PROTO_DIRECTORY_HASH_LENGTH)}`;
};

export const protoPath = Effect.fn("protoPath")(function* (file: string) {
  const embedded = embeddedProto(file);
  if (embedded === undefined) return fileURLToPath(new URL(`./protos/${file}`, import.meta.url));
  const paths = yield* Path.Path;
  const path = paths.join(tmpdir(), protoDirectory(embedded), file);
  if (!(yield* exists(path))) yield* writeAtomic(path, embedded);
  return path;
}, Effect.orDie);

const loadProto = Effect.fn("loadProto")(function* (file: string) {
  const path = yield* protoPath(file);
  // proto-loader's package definition is untyped.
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

const EMPTY = new Uint8Array(0);

// A blob Xcode sent inline or as a file it wrote.
const bytesOf = (fileSystem: FileSystem.FileSystem, bytes: CasBytes | undefined) => {
  if (bytes?.contents === "filePath" && bytes.filePath) return fileSystem.readFile(bytes.filePath);
  return Effect.succeed(bytes?.data ? new Uint8Array(bytes.data) : EMPTY);
};

const idOf = (id: Uint8Array | undefined) => new Uint8Array(id ?? []);

const errorReply = (description: string) => ({ error: { description } });
const outcomeErrorReply = (description: string) => ({
  outcome: Outcome.Error,
  error: { description },
});

const errorText = (error: unknown) => String((error as { message?: unknown })?.message ?? error);

export class GrpcServer extends Context.Service<GrpcServer, { readonly address: string }>()(
  "warmbuild/GrpcServer",
) {
  // Serves `socket` and each of `tagged` (socket → tag), whose key lookups are also counted by tag.
  static readonly layer = (socket: string, tagged: ReadonlyMap<string, string> = new Map()) =>
    Layer.effect(GrpcServer, makeServer(socket, tagged));
}

const makeServer = (socket: string, tagged: ReadonlyMap<string, string>) =>
  Effect.gen(function* () {
    const cas = yield* Cas;
    const local = yield* LocalStore;
    const stats = yield* Stats;
    const fileSystem = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    const context = yield* Effect.context<never>();
    const services = yield* loadServices;
    const runRequest = Effect.runPromiseWith(context);

    // Runs one request's effect for grpc-js. Failures are answered, never thrown: Xcode treats an
    // answered error as a miss and builds on.
    const handle =
      <A>(
        name: string,
        work: (call: Call) => Effect.Effect<A, unknown>,
        onError: (description: string) => unknown,
      ): Handler =>
      (call, callback) => {
        runRequest(work(call)).then(
          (value) => callback(null, value),
          (error) => {
            stats.add("errors");
            callback(null, onError(`${name}: ${errorText(error)}`));
          },
        );
      };

    const reply = (blob: Uint8Array, writeToDisk: boolean) =>
      writeToDisk && blob.length > FILE_THRESHOLD
        ? local.writeOut(blob).pipe(Effect.map((filePath) => ({ filePath })))
        : Effect.succeed({ data: blob });

    const put = (call: Call) =>
      Effect.gen(function* () {
        const blob = yield* bytesOf(fileSystem, call.request.data?.blob);
        const references: ReadonlyArray<{ id: Uint8Array }> = call.request.data?.references ?? [];
        const refs = references.map((reference) => new Uint8Array(reference.id));
        return { casId: { id: yield* cas.put(refs, blob) } };
      });

    const save = (call: Call) =>
      Effect.gen(function* () {
        const blob = yield* bytesOf(fileSystem, call.request.data?.blob);
        return { casId: { id: yield* cas.put([], blob) } };
      });

    const get = (call: Call) =>
      Effect.gen(function* () {
        const found = yield* cas.get(idOf(call.request.casId?.id));
        if (!found) return { outcome: Outcome.NotFound };
        const blob = yield* reply(found.blob, call.request.writeToDisk);
        const references = found.refs.map((id) => ({ id }));
        return { outcome: Outcome.Success, data: { blob, references } };
      });

    const load = (call: Call) =>
      Effect.gen(function* () {
        const found = yield* cas.get(idOf(call.request.casId?.id));
        if (!found) return { outcome: Outcome.NotFound };
        const blob = yield* reply(found.blob, call.request.writeToDisk);
        return { outcome: Outcome.Success, data: { blob } };
      });

    const casService = {
      Put: handle("Put", put, errorReply),
      Save: handle("Save", save, errorReply),
      Get: handle("Get", get, outcomeErrorReply),
      Load: handle("Load", load, outcomeErrorReply),
    };

    const getValue = (tag: string | undefined) => (call: Call) =>
      Effect.gen(function* () {
        const value = yield* cas.getKv(idOf(call.request.key));
        if (tag !== undefined) stats.lookup(tag, value !== undefined);
        if (!value) return { outcome: Outcome.NotFound };
        return { outcome: Outcome.Success, value: { entries: Object.fromEntries(value) } };
      });

    const putValue = (call: Call) =>
      Effect.gen(function* () {
        const sent = (call.request.value?.entries ?? {}) as Record<string, Uint8Array>;
        const entries = Object.entries(sent).map(
          ([name, id]) => [name, new Uint8Array(id)] as const,
        );
        yield* cas.putKv(idOf(call.request.key), new Map(entries));
        return {};
      });

    const kvService = (tag: string | undefined) => ({
      GetValue: handle("GetValue", getValue(tag), outcomeErrorReply),
      PutValue: handle("PutValue", putValue, errorReply),
    });

    const bind = (server: grpc.Server, path: string) =>
      Effect.callback<grpc.Server, Error>((resume) => {
        const credentials = grpc.ServerCredentials.createInsecure();
        server.bindAsync(`unix://${path}`, credentials, (error) =>
          resume(error ? Effect.fail(error) : Effect.succeed(server)),
        );
      });

    const shutDown = (server: grpc.Server) =>
      Effect.callback<void>((resume) => {
        const force = setTimeout(() => server.forceShutdown(), SHUTDOWN_GRACE_MS);
        server.tryShutdown(() => {
          clearTimeout(force);
          resume(Effect.void);
        });
      });

    const start = (path: string, tag: string | undefined) =>
      Effect.gen(function* () {
        const server = new grpc.Server(SERVER_OPTIONS);
        server.addService(services.cas.CASDBService.service, casService);
        server.addService(services.kv.KeyValueDB.service, kvService(tag));
        // A socket file left by an earlier server would make the bind fail.
        yield* fileSystem.remove(path, { force: true });
        yield* fileSystem.makeDirectory(paths.dirname(path), { recursive: true });
        return yield* bind(server, path);
      });

    const listen = (path: string, tag: string | undefined) =>
      Effect.acquireRelease(start(path, tag), shutDown).pipe(Effect.orDie);

    yield* listen(socket, undefined);
    // A tagged socket that cannot be bound only loses its counts: its builds fall back to `socket`
    // when the xcconfig drops it.
    for (const [path, tag] of tagged) {
      yield* listen(path, tag).pipe(Effect.catchCause(() => Effect.void));
    }
    return { address: `unix://${socket}` };
  });
