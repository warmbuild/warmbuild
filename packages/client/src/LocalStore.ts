import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Context, Effect, Layer } from "effect";

// The local tier: everything this build wrote or fetched, so a read-only build can read back its
// own outputs and every object is fetched once. It outlives a server restart.
export class LocalStore extends Context.Service<
  LocalStore,
  {
    readonly dir: string;
    readonly getObject: (hex: string) => Effect.Effect<Uint8Array | undefined>;
    readonly putObject: (hex: string, bytes: Uint8Array) => Effect.Effect<void>;
    readonly getKv: (hex: string) => Effect.Effect<Uint8Array | undefined>;
    readonly putKv: (hex: string, bytes: Uint8Array) => Effect.Effect<void>;
    // A payload as a file for Xcode to take, named by its hash.
    readonly writeOut: (blob: Uint8Array) => Effect.Effect<string>;
  }
>()("warmbuild/LocalStore") {
  static readonly layer = (dir: string) =>
    Layer.effect(
      LocalStore,
      Effect.gen(function* () {
        for (const d of ["obj", "kv", "out", "tmp"]) yield* Effect.promise(() => mkdir(join(dir, d), { recursive: true }));
        const known = new Set<string>();
        const atomic = (path: string, bytes: Uint8Array) =>
          Effect.promise(async () => {
            const tmp = join(dir, "tmp", `${process.pid}-${randomBytes(6).toString("hex")}`);
            await writeFile(tmp, bytes);
            await rename(tmp, path);
          });
        const read = (path: string) =>
          Effect.promise(() => readFile(path).then((b) => new Uint8Array(b.buffer, b.byteOffset, b.byteLength), () => undefined));
        return {
          dir,
          getObject: (hex) => read(join(dir, "obj", hex)),
          putObject: (hex, bytes) =>
            known.has(hex)
              ? Effect.void
              : atomic(join(dir, "obj", hex), bytes).pipe(Effect.tap(() => Effect.sync(() => known.add(hex)))),
          getKv: (hex) => read(join(dir, "kv", hex)),
          putKv: (hex, bytes) => atomic(join(dir, "kv", hex), bytes),
          writeOut: (blob) =>
            Effect.gen(function* () {
              const path = join(dir, "out", createHash("sha256").update(blob).digest("hex"));
              yield* atomic(path, blob);
              return path;
            }),
        };
      }),
    );
}
