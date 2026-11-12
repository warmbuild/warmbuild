import { Protocol } from "@warmbuild/api";
import { Effect, Layer } from "effect";
import { Transport, TransportError } from "./Transport.ts";

const { Op, Status, toHex } = Protocol;

// An in-memory cache API for tests: the same answers as the Worker, with knobs for failure.
export class FakeStore {
  readonly objects = new Map<string, Uint8Array>();
  readonly kv = new Map<string, Uint8Array>();
  readonly bundles = new Map<string, Uint8Array>();
  readonly batches: Array<ReadonlyArray<Protocol.BatchOp>> = [];
  readonly reports: Array<unknown> = [];
  failNext = 0;
  unavailable = false;
  latencyMs = 0;
  corrupt = new Set<string>();
  // Like the Worker: read bodies past this many bytes per batch answer Deferred.
  maxResponseBytes = Infinity;

  get reads() {
    return this.batches.flat().filter((o) => o.op === Op.GetObject || o.op === Op.GetKv || o.op === Op.GetBundle).length;
  }

  layer(options: { readonly canWrite: boolean }) {
    const store = this;
    return Layer.succeed(Transport, {
      canWrite: Effect.succeed(options.canWrite),
      tenantId: Effect.succeed("fake"),
      report: (r) => Effect.sync(() => void store.reports.push(r)),
      ciReport: (r) => Effect.sync(() => void store.reports.push(r)),
      testHints: () => Effect.succeed({ failing: [], flaky: [] }),
      testResults: () => Effect.succeed([]),
      repositories: Effect.succeed([]),
      insights: (repository) => Effect.succeed({ repository: repository ?? "", jobs: [], split: {}, findings: [], latest: null, selection: null }),
      tests: () => Effect.succeed([]),
      ciReportById: (id) => Effect.fail(new TransportError({ message: `no report ${id}`, unavailable: false })),
      send: (ops) =>
        Effect.gen(function* () {
          if (store.latencyMs) yield* Effect.sleep(store.latencyMs);
          if (store.unavailable) return yield* new TransportError({ message: "not approved", unavailable: true });
          if (store.failNext > 0) {
            store.failNext--;
            return yield* new TransportError({ message: "boom", unavailable: false });
          }
          store.batches.push(ops);
          let responseBytes = 0;
          const capped = (r: Protocol.BatchResult) => {
            if (r.body.length === 0) return r;
            if (responseBytes + r.body.length > store.maxResponseBytes && responseBytes > 0) return Protocol.result(Status.Deferred);
            responseBytes += r.body.length;
            return r;
          };
          return ops.map(({ op, key, body }) => capped((() => {
            const hex = toHex(key);
            const isWrite = op === Op.PutObject || op === Op.PutKv || op === Op.PutBundle;
            if (isWrite && !options.canWrite) return Protocol.result(Status.Denied);
            switch (op) {
              case Op.GetObject: {
                const found = store.objects.get(hex);
                if (!found) return Protocol.result(Status.NotFound);
                if (store.corrupt.has(hex)) return Protocol.result(Status.Ok, new Uint8Array([...found, 0]));
                return Protocol.result(Status.Ok, found);
              }
              case Op.GetKv: {
                const found = store.kv.get(hex);
                return found ? Protocol.result(Status.Ok, found) : Protocol.result(Status.NotFound);
              }
              case Op.GetBundle: {
                const bundle = store.bundles.get(hex);
                if (bundle) return Protocol.result(Status.Ok, bundle);
                const kv = store.kv.get(hex);
                return kv
                  ? Protocol.result(Status.Ok, Protocol.encodeBundle({ kv, objects: [] }))
                  : Protocol.result(Status.NotFound);
              }
              case Op.PutObject:
                store.objects.set(hex, body);
                return Protocol.result(Status.Ok);
              case Op.PutKv:
                store.kv.set(hex, body);
                return Protocol.result(Status.Ok);
              case Op.PutBundle:
                store.bundles.set(hex, body);
                return Protocol.result(Status.Ok);
            }
          })()));
        }),
    });
  }
}
