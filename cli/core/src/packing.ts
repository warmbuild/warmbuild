import * as zlib from "node:zlib";
import { Limits, Protocol } from "@warmbuild/api";
import { Effect, Semaphore } from "effect";

// How objects travel to and from the remote tier: one byte naming the packing, then the object as
// it is, or its length (four bytes, little-endian) and the object compressed with zstd when that
// is smaller. Compiler outputs halve, and with them
// the time a fresh runner spends downloading and a cold build uploading. node:zlib compresses on
// its thread pool, off the thread that answers Xcode.

const { Packing } = Protocol;

// zstd's own default: about twice the ratio's worth of level 1's speed is not needed here, and
// higher levels cost a cold build CPU it is using to compile.
const ZSTD_LEVEL = 3;
// A smaller object does not shrink by more than its frame's overhead.
const MIN_BYTES_WORTH_COMPRESSING = 256;
// Node has zstd from 22.15; an older one stores objects as they are and cannot read packed ones.
const hasZstd = typeof zlib.zstdCompress === "function";

// As many as node's thread pool runs at once: more would only queue there, each holding a zstd
// context of megabytes.
const AT_ONCE = 4;
const turns = Semaphore.makeUnsafe(AT_ONCE);

const ZSTD_HEADER_BYTES = 1 + Protocol.PACKED_LENGTH_BYTES;

const packedPlain = (bytes: Uint8Array) => {
  const packed = new Uint8Array(1 + bytes.length);
  packed[0] = Packing.Plain;
  packed.set(bytes, 1);
  return packed;
};

const packedZstd = (length: number, compressed: Uint8Array) => {
  const packed = new Uint8Array(ZSTD_HEADER_BYTES + compressed.length);
  packed[0] = Packing.Zstd;
  new DataView(packed.buffer).setUint32(1, length, true);
  packed.set(compressed, ZSTD_HEADER_BYTES);
  return packed;
};

// The rest of the client compares and stores Uint8Arrays, not node's Buffers.
const plainBytes = (buffer: Buffer) =>
  new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);

// node:zlib throws at once for options it rejects, and reports everything else to the callback;
// either way the answer here is "no bytes", never a defect that takes its caller's siblings down.
const orNothing = (start: () => void, resume: (nothing: Effect.Effect<undefined>) => void) => {
  try {
    start();
  } catch {
    resume(Effect.succeed(undefined));
  }
};

const compress = (bytes: Uint8Array) =>
  Effect.callback<Uint8Array | undefined>((resume) => {
    const options = { params: { [zlib.constants.ZSTD_c_compressionLevel]: ZSTD_LEVEL } };
    const start = () =>
      zlib.zstdCompress(bytes, options, (error, compressed) =>
        resume(Effect.succeed(error ? undefined : compressed)),
      );
    orNothing(start, resume);
  });

// node collects the output in chunks and joins them; one chunk of the object's length saves the
// copy, which otherwise costs more than the decompression.
const decompress = (payload: Uint8Array, length: number) =>
  Effect.callback<Uint8Array | undefined>((resume) => {
    const chunkSize = Math.max(length, zlib.constants.Z_MIN_CHUNK);
    const options = { maxOutputLength: length, chunkSize };
    const start = () =>
      zlib.zstdDecompress(payload, options, (error, bytes) =>
        resume(Effect.succeed(error ? undefined : plainBytes(bytes))),
      );
    orNothing(start, resume);
  });

export const pack = (bytes: Uint8Array): Effect.Effect<Uint8Array> =>
  Effect.gen(function* () {
    if (!hasZstd || bytes.length < MIN_BYTES_WORTH_COMPRESSING) return packedPlain(bytes);
    const compressed = yield* turns.withPermits(1)(compress(bytes));
    const smaller = compressed && ZSTD_HEADER_BYTES + compressed.length < bytes.length;
    return smaller ? packedZstd(bytes.length, compressed) : packedPlain(bytes);
  });

// Undefined for bytes that are not a packed object, or are packed in a way this Node cannot read.
export const unpack = (packed: Uint8Array): Effect.Effect<Uint8Array | undefined> => {
  if (!Protocol.isPacked(packed)) return Effect.succeed(undefined);
  if (packed[0] === Packing.Plain) return Effect.succeed(packed.subarray(1));
  if (!hasZstd) return Effect.succeed(undefined);
  const view = new DataView(packed.buffer, packed.byteOffset, packed.byteLength);
  const length = view.getUint32(1, true);
  // No object is empty: its encoding always holds at least a field.
  if (length === 0 || length > Limits.maxObjectBytes) return Effect.succeed(undefined);
  const unpacked = turns.withPermits(1)(decompress(packed.subarray(ZSTD_HEADER_BYTES), length));
  return unpacked.pipe(Effect.map((bytes) => (bytes?.length === length ? bytes : undefined)));
};
