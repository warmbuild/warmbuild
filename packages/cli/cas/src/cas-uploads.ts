import { Protocol } from "@warmbuild/api";
import { Deferred, type Duration, Effect } from "effect";
import { pack } from "@warmbuild/core/packing";
import type { CasTiers } from "./cas-fetches.ts";
import { decodeObject, idsNamedBy, isObjectId } from "./cas-keys.ts";

const { Op, Status, toHex } = Protocol;

const countWrite = (stats: CasTiers["stats"], status: Protocol.Status, size: number) =>
  Effect.sync(() => {
    if (status !== Status.Ok) {
      stats.add("lostWrites");
      if (status === Status.Denied) stats.add("deniedWrites");
      return false;
    }
    stats.add("remoteWrites");
    stats.add("bytesUp", size);
    return true;
  });

export const makeUploads = ({ local, remote, stats }: CasTiers) => {
  const uploads = new Map<string, Deferred.Deferred<boolean>>();
  const background = new Set<Deferred.Deferred<boolean>>();

  const settleInBackground = Effect.fnUntraced(
    function* (work: Effect.Effect<boolean>, done: Deferred.Deferred<boolean>) {
      const ok = yield* Effect.catchCause(work, () => Effect.succeed(false));
      yield* Deferred.succeed(done, ok);
    },
    (settling, _work, done) =>
      Effect.ensuring(
        settling,
        Effect.sync(() => background.delete(done)),
      ),
  );

  const inBackground = Effect.fnUntraced(function* (work: Effect.Effect<boolean>) {
    const done = yield* Deferred.make<boolean>();
    background.add(done);
    yield* Effect.forkDetach(settleInBackground(work, done));
    return done;
  });

  const write = Effect.fnUntraced(function* (op: Protocol.Op, key: Uint8Array, body: Uint8Array) {
    const result = yield* remote.run({ op, key, body });
    return yield* countWrite(stats, result.status, body.length);
  });

  const uploadObject = Effect.fnUntraced(function* (id: Uint8Array, bytes: Uint8Array) {
    const packed = yield* pack(bytes);
    return yield* write(Op.PutPacked, id, packed);
  });

  const startObjectUpload = Effect.fnUntraced(function* (
    id: Uint8Array,
    hex: string,
    bytes: Uint8Array,
  ) {
    if (uploads.has(hex)) return;
    const done = yield* inBackground(uploadObject(id, bytes));
    uploads.set(hex, done);
  });

  const namedLocally = (value: Protocol.KvValue) =>
    Effect.gen(function* () {
      const queue = idsNamedBy(value);
      const named = new Set<string>();
      while (queue.length > 0) {
        const hex = toHex(queue.shift()!);
        if (named.has(hex)) continue;
        const bytes = yield* local.getObject(hex);
        if (!bytes) continue;
        named.add(hex);
        queue.push(...(decodeObject(bytes)?.refs.filter(isObjectId) ?? []));
      }
      return [...named];
    });

  const objectsUploaded = (named: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      for (const hex of named) {
        const upload = uploads.get(hex);
        if (!upload) continue;
        const uploaded = yield* Deferred.await(upload);
        if (!uploaded) return false;
      }
      return true;
    });

  // An entry goes up only after every object it names, so a reader never finds an entry whose
  // objects are missing.
  const uploadEntry = (hashedKey: Uint8Array, kv: Uint8Array, value: Protocol.KvValue) =>
    Effect.gen(function* () {
      const named = yield* namedLocally(value);
      const objectsUp = yield* objectsUploaded(named);
      if (!objectsUp) {
        stats.add("lostWrites");
        return false;
      }
      return yield* write(Op.PutKv, hashedKey, kv);
    });

  const startEntryUpload = (hashedKey: Uint8Array, kv: Uint8Array, value: Protocol.KvValue) =>
    inBackground(uploadEntry(hashedKey, kv, value));

  // Uploads started while flushing are waited for too.
  const flush = (timeout: Duration.Input) =>
    Effect.gen(function* () {
      while (background.size > 0) {
        yield* Effect.forEach([...background], Deferred.await, {
          concurrency: "unbounded",
          discard: true,
        });
      }
    }).pipe(Effect.timeoutOrElse({ duration: timeout, orElse: () => Effect.void }));

  return { write, startObjectUpload, startEntryUpload, flush };
};
