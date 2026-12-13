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

  const inBackground = (work: Effect.Effect<boolean>) =>
    Effect.gen(function* () {
      const done = yield* Deferred.make<boolean>();
      background.add(done);
      const settle = work.pipe(
        Effect.catchCause(() => Effect.succeed(false)),
        Effect.flatMap((ok) => Deferred.succeed(done, ok)),
        Effect.ensuring(Effect.sync(() => background.delete(done))),
      );
      yield* Effect.forkDetach(settle);
      return done;
    });

  const write = (op: Protocol.Op, key: Uint8Array, body: Uint8Array) =>
    remote
      .run({ op, key, body })
      .pipe(Effect.flatMap((r) => countWrite(stats, r.status, body.length)));

  const uploadObject = (id: Uint8Array, bytes: Uint8Array) =>
    pack(bytes).pipe(Effect.flatMap((packed) => write(Op.PutPacked, id, packed)));

  const startObjectUpload = (id: Uint8Array, hex: string, bytes: Uint8Array) => {
    if (uploads.has(hex)) return Effect.void;
    const remember = (done: Deferred.Deferred<boolean>) => {
      uploads.set(hex, done);
    };
    return inBackground(uploadObject(id, bytes)).pipe(Effect.map(remember));
  };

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
        if (upload && !(yield* Deferred.await(upload))) return false;
      }
      return true;
    });

  // An entry goes up only after every object it names, so a reader never finds an entry whose
  // objects are missing.
  const uploadEntry = (hashedKey: Uint8Array, kv: Uint8Array, value: Protocol.KvValue) =>
    Effect.gen(function* () {
      const named = yield* namedLocally(value);
      if (!(yield* objectsUploaded(named))) {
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
