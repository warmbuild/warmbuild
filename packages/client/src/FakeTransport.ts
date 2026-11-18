import { Protocol } from "@warmbuild/api";
import { Effect, Layer } from "effect";
import { Transport, TransportError } from "./Transport.ts";

const { Op, Status, toHex } = Protocol;

const isRead = (op: Protocol.BatchOp) =>
  op.op === Op.GetObject || op.op === Op.GetKv || op.op === Op.GetBundle;

const isWrite = (op: Protocol.Op) =>
  op === Op.PutObject || op === Op.PutKv || op === Op.PutBundle;

// An in-memory cache API for tests: the same answers as the Worker, with knobs for failure.
export class FakeStore {
  readonly objects = new Map<string, Uint8Array>();
  readonly kv = new Map<string, Uint8Array>();
  readonly bundles = new Map<string, Uint8Array>();
  // Objects as their writers packed them.
  readonly packed = new Map<string, Uint8Array>();
  readonly batches: Array<ReadonlyArray<Protocol.BatchOp>> = [];
  readonly reports: Array<unknown> = [];
  failNext = 0;
  unavailable = false;
  latencyMs = 0;
  corrupt = new Set<string>();
  // Like the Worker: read bodies past this many bytes per batch answer Deferred.
  maxResponseBytes = Infinity;

  get reads() {
    return this.batches.flat().filter(isRead).length;
  }

  // A batch's answers: a body that would take the response past maxResponseBytes answers
  // Deferred, except the first, which always goes through.
  private responseCap() {
    let responseBytes = 0;
    return (result: Protocol.BatchResult) => {
      if (result.body.length === 0) return result;
      const over = responseBytes + result.body.length > this.maxResponseBytes;
      if (over && responseBytes > 0) return Protocol.result(Status.Deferred);
      responseBytes += result.body.length;
      return result;
    };
  }

  private getObject(hex: string) {
    const found = this.objects.get(hex);
    if (!found) return Protocol.result(Status.NotFound);
    if (this.corrupt.has(hex)) return Protocol.result(Status.Ok, new Uint8Array([...found, 0]));
    return Protocol.result(Status.Ok, found);
  }

  private getKv(hex: string) {
    const found = this.kv.get(hex);
    return found ? Protocol.result(Status.Ok, found) : Protocol.result(Status.NotFound);
  }

  // Without a bundle, the bare entry comes back as a bundle of no objects.
  private getBundle(hex: string) {
    const bundle = this.bundles.get(hex);
    if (bundle) return Protocol.result(Status.Ok, bundle);
    const kv = this.kv.get(hex);
    if (!kv) return Protocol.result(Status.NotFound);
    return Protocol.result(Status.Ok, Protocol.encodeBundle({ kv, objects: [] }));
  }

  private getPacked(hex: string) {
    const found = this.packed.get(hex);
    return found ? Protocol.result(Status.Ok, found) : Protocol.result(Status.NotFound);
  }

  private keep(into: Map<string, Uint8Array>, hex: string, body: Uint8Array) {
    into.set(hex, body);
    return Protocol.result(Status.Ok);
  }

  private answer({ op, key, body }: Protocol.BatchOp, canWrite: boolean): Protocol.BatchResult {
    const hex = toHex(key);
    if (isWrite(op) && !canWrite) return Protocol.result(Status.Denied);
    switch (op) {
      case Op.GetObject:
        return this.getObject(hex);
      case Op.GetKv:
        return this.getKv(hex);
      case Op.GetBundle:
        return this.getBundle(hex);
      case Op.PutObject:
        return this.keep(this.objects, hex, body);
      case Op.PutKv:
        return this.keep(this.kv, hex, body);
      case Op.PutBundle:
        return this.keep(this.bundles, hex, body);
      case Op.GetPacked:
        return this.getPacked(hex);
      case Op.PutPacked:
        return this.keep(this.packed, hex, body);
    }
  }

  private send(ops: ReadonlyArray<Protocol.BatchOp>, canWrite: boolean) {
    const fake = this;
    return Effect.gen(function* () {
      if (fake.latencyMs) yield* Effect.sleep(fake.latencyMs);
      if (fake.unavailable) {
        return yield* new TransportError({ message: "not approved", unavailable: true });
      }
      if (fake.failNext > 0) {
        fake.failNext -= 1;
        return yield* new TransportError({ message: "boom", unavailable: false });
      }
      fake.batches.push(ops);
      const capped = fake.responseCap();
      return ops.map((op) => capped(fake.answer(op, canWrite)));
    });
  }

  layer(options: { readonly canWrite: boolean }) {
    const insights = (repository: string | undefined) =>
      Effect.succeed({
        repository: repository ?? "",
        jobs: [],
        split: {},
        findings: [],
        latest: null,
        selection: null,
      });
    return Layer.succeed(Transport, {
      canWrite: Effect.succeed(options.canWrite),
      tenantId: Effect.succeed("fake"),
      report: (report) => Effect.sync(() => void this.reports.push(report)),
      ciReport: (report) => Effect.sync(() => void this.reports.push(report)),
      testHints: () => Effect.succeed({ failing: [], flaky: [] }),
      testResults: () => Effect.succeed([]),
      repositories: Effect.succeed([]),
      insights,
      tests: () => Effect.succeed([]),
      ciReportById: (id) =>
        Effect.fail(new TransportError({ message: `no report ${id}`, unavailable: false })),
      send: (ops) => this.send(ops, options.canWrite),
    });
  }
}
