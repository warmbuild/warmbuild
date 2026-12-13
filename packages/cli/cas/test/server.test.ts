import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import * as grpc from "@grpc/grpc-js";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { FakeStore } from "../src/transport/fake-transport.ts";
import { loadServices } from "../src/grpc-protos.ts";
import { GrpcServer } from "../src/grpc-server.ts";
import { selftest } from "../src/selftest.ts";
import { serverLayer } from "../src/server.ts";

type Client = Record<
  string,
  (request: unknown, callback: (error: unknown, response: any) => void) => void
> & {
  close: () => void;
};

const call = (client: Client, method: string, request: unknown) =>
  Effect.callback<any, unknown>((resume) => {
    client[method]!(request, (error, response) =>
      resume(error ? Effect.fail(error) : Effect.succeed(response)),
    );
  });

const connect = (
  service: new (address: string, credentials: grpc.ChannelCredentials) => Client,
  socket: string,
) =>
  Effect.acquireRelease(
    Effect.sync(() => new service(`unix://${socket}`, grpc.credentials.createInsecure())),
    (client) => Effect.sync(() => client.close()),
  );

const withServer = <A, E>(work: (socket: string) => Effect.Effect<A, E, any>) => {
  const dir = mkdtempSync(join(tmpdir(), "warmbuild-server-"));
  const socket = join(dir, "warmbuild.sock");
  const store = new FakeStore();
  const layer = serverLayer(
    { socket, dir: join(dir, "store"), url: "http://unused" },
    store.layer({ canWrite: false }),
  );
  return Effect.gen(function* () {
    yield* GrpcServer;
    return yield* work(socket);
  }).pipe(
    Effect.provide(Layer.provideMerge(layer, NodeServices.layer)),
    Effect.scoped,
  ) as Effect.Effect<A, E>;
};

describe("the gRPC server", () => {
  it.live("answers the selftest once it listens, and not on a socket nobody serves", () =>
    withServer((socket) =>
      Effect.gen(function* () {
        expect(yield* selftest(socket)).toBe(true);
        expect(yield* selftest(`${socket}.missing`, 500)).toBe(false);
      }),
    ),
  );

  it.live("stores what Xcode puts and gives it back, objects and entries", () =>
    withServer((socket) =>
      Effect.gen(function* () {
        const { cas, kv } = yield* loadServices;
        const objects = yield* connect(cas.CASDBService, socket);
        const values = yield* connect(kv.KeyValueDB, socket);
        const blob = new TextEncoder().encode("compiled output");
        const saved = yield* call(objects, "Put", {
          data: { blob: { data: blob }, references: [] },
        });
        const loaded = yield* call(objects, "Load", { casId: { id: saved.casId.id } });
        expect(loaded.outcome).toBe(2);
        expect(new Uint8Array(loaded.data.blob.data)).toEqual(blob);

        const key = Buffer.from("compile key");
        yield* call(values, "PutValue", { key, value: { entries: { output: saved.casId.id } } });
        const found = yield* call(values, "GetValue", { key });
        expect(found.outcome).toBe(2);
        expect(new Uint8Array(found.value.entries.output)).toEqual(new Uint8Array(saved.casId.id));
        const missing = yield* call(values, "GetValue", { key: Buffer.from("other key") });
        expect(missing.outcome).toBe(1);
      }),
    ),
  );
});
