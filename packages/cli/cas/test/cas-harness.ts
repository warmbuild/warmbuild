import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Protocol } from "@warmbuild/api";
import { NodeServices } from "@effect/platform-node";
import { Effect, Layer } from "effect";
import { Cas } from "../src/cas.ts";
import { sha256 } from "../src/cas-keys.ts";
import type { FakeStore } from "../src/transport/fake-transport.ts";
import { LocalStore } from "../src/local-tier/local-store.ts";
import { defaultRemoteOptions, Remote } from "../src/remote.ts";
import { Stats } from "../src/stats.ts";

export const text = (s: string) => new TextEncoder().encode(s);

export const client = (
  store: FakeStore,
  options: { canWrite: boolean; dir?: string; readOnly?: boolean },
) => {
  const dir = options.dir ?? mkdtempSync(join(tmpdir(), "warmbuild-"));
  const transport = store.layer({ canWrite: options.canWrite });
  const local = LocalStore.layer(dir).pipe(Layer.provide(NodeServices.layer));
  const base = Layer.mergeAll(local, Stats.layer, transport);
  const remote = Remote.layer({ ...defaultRemoteOptions, cooldown: "1 minute" }).pipe(
    Layer.provide(base),
  );
  return Cas.layer({ readOnly: options.readOnly === true }).pipe(
    Layer.provideMerge(Layer.mergeAll(base, remote)),
  );
};

export const run = <A>(
  layer: ReturnType<typeof client>,
  f: (cas: Cas["Service"], stats: Stats["Service"]) => Effect.Effect<A>,
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      return yield* f(yield* Cas, yield* Stats);
    }).pipe(Effect.provide(layer)),
  );

export const fill = (cas: Cas["Service"], name: string) =>
  Effect.gen(function* () {
    const leaf = yield* cas.put([], text(`${name} leaf`));
    const root = yield* cas.put([leaf], text(`${name} root`));
    yield* cas.putKv(text(`${name} key`), new Map([["output", root]]));
    return { leaf, root };
  });

export const xcodeValue = (ids: ReadonlyArray<Uint8Array>) => {
  const outputs = ids.flatMap((id) => {
    const digest = [0x0a, 65, 0, ...sha256(id), ...sha256(sha256(id))];
    const named = [...digest, 0x12, 32, ...id];
    const inner = [0x12, named.length, ...named];
    return [0x12, inner.length, ...inner];
  });
  return new Uint8Array([0x0a, 4, 0x0a, 2, 2, 0, ...outputs]);
};

export const fillLikeXcode = (cas: Cas["Service"], name: string) =>
  Effect.gen(function* () {
    const leaves = [yield* cas.put([], text(`${name} a`)), yield* cas.put([], text(`${name} b`))];
    const roots = [
      yield* cas.put([leaves[0]!], text(`${name} root a`)),
      yield* cas.put([leaves[1]!], text(`${name} root b`)),
    ];
    yield* cas.putKv(text(`${name} key`), new Map([["value", xcodeValue(roots)]]));
    return { leaves, roots };
  });

export const isObjectRead = (op: Protocol.BatchOp) => op.op === Protocol.Op.GetPacked;
