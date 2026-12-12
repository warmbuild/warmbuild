import { Effect, FileSystem, Option } from "effect";

// The UUIDs of a Mach-O file's slices (thin or universal), read from its load commands: what a
// crash report's image UUID is matched against to find the binary or dSYM that built it.

export interface SliceUuid {
  readonly arch: string;
  readonly uuid: string;
}

const CPU: Readonly<Record<number, string>> = {
  0x0100000c: "arm64",
  0x01000007: "x86_64",
  0x0200000c: "arm64_32",
};
const MH_MAGIC = 0xfeedface;
const MH_MAGIC_64 = 0xfeedfacf;
const FAT_MAGIC = 0xcafebabe;
const FAT_MAGIC_64 = 0xcafebabf;
const LC_UUID = 0x1b;
// The load commands sit right after the header; LC_UUID comes early, well within this.
const HEADER_BYTES = 64 * 1024;
const MACH_HEADER_BYTES = 28;
const MACH_HEADER_64_BYTES = 32;
const LOAD_COMMAND_BYTES = 8;
const UUID_COMMAND_BYTES = 24;
const FAT_HEADER_BYTES = 8;
const FAT_ARCH_BYTES = 20;
const FAT_ARCH_64_BYTES = 32;
// A fat_arch entry starts with cputype and cpusubtype; the slice's offset follows them, 32 bits
// wide in FAT_MAGIC, 64 in FAT_MAGIC_64.
const FAT_ARCH_OFFSET_AT = 8;
// No universal binary has more slices than this; a bigger count is not a Mach-O file.
const MAX_SLICES = 16;

type ReadAt = (offset: number, length: number) => Effect.Effect<Buffer>;

const uuidString = (bytes: Buffer) => {
  const hex = bytes.toString("hex");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)]
    .join("-");
};

// The LC_UUID of one thin Mach-O image whose header starts at `offset`.
const thinSlice = (readAt: ReadAt, offset: number) =>
  Effect.map(readAt(offset, HEADER_BYTES), (header): SliceUuid | undefined => {
    if (header.length < MACH_HEADER_64_BYTES) return undefined;
    const magic = header.readUInt32LE(0);
    if (magic !== MH_MAGIC_64 && magic !== MH_MAGIC) return undefined;
    const cpu = header.readUInt32LE(4);
    const arch = CPU[cpu] ?? `cpu${cpu}`;
    const commands = header.readUInt32LE(16);
    let at = magic === MH_MAGIC_64 ? MACH_HEADER_64_BYTES : MACH_HEADER_BYTES;
    for (let index = 0; index < commands && at + LOAD_COMMAND_BYTES <= header.length; index++) {
      const command = header.readUInt32LE(at);
      const size = header.readUInt32LE(at + 4);
      if (command === LC_UUID && at + UUID_COMMAND_BYTES <= header.length) {
        return { arch, uuid: uuidString(header.subarray(at + 8, at + UUID_COMMAND_BYTES)) };
      }
      if (size < LOAD_COMMAND_BYTES) return undefined;
      at += size;
    }
    return undefined;
  });

// The slice offsets a universal binary's fat header lists.
const fatOffsets = (readAt: ReadAt, header: Buffer) =>
  Effect.gen(function* () {
    const wide = header.readUInt32BE(0) === FAT_MAGIC_64;
    const entryBytes = wide ? FAT_ARCH_64_BYTES : FAT_ARCH_BYTES;
    const count = Math.min(header.readUInt32BE(4), MAX_SLICES);
    const table = yield* readAt(FAT_HEADER_BYTES, count * entryBytes);
    const offsets: Array<number> = [];
    for (let index = 0; index < count; index++) {
      const entry = index * entryBytes;
      const offsetAt = entry + FAT_ARCH_OFFSET_AT;
      if (offsetAt + (wide ? 8 : 4) > table.length) break;
      offsets.push(wide ? Number(table.readBigUInt64BE(offsetAt)) : table.readUInt32BE(offsetAt));
    }
    return offsets;
  });

const slicesOf = (readAt: ReadAt) =>
  Effect.gen(function* () {
    const header = yield* readAt(0, FAT_HEADER_BYTES);
    if (header.length < FAT_HEADER_BYTES) return [];
    const magic = header.readUInt32BE(0);
    const offsets =
      magic === FAT_MAGIC || magic === FAT_MAGIC_64 ? yield* fatOffsets(readAt, header) : [0];
    const slices = yield* Effect.forEach(offsets, (offset) => thinSlice(readAt, offset));
    return slices.filter((slice): slice is SliceUuid => slice !== undefined);
  });

const toBuffer = (bytes: Uint8Array) =>
  Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);

const readSlices = (path: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const file = yield* fileSystem.open(path, { flag: "r" });
      const readAt: ReadAt = (offset, length) =>
        file.seek(BigInt(offset), "start").pipe(
          Effect.andThen(file.readAlloc(length)),
          Effect.map((bytes) => toBuffer(Option.getOrElse(bytes, () => new Uint8Array(0)))),
          Effect.orElseSucceed(() => Buffer.alloc(0)),
        );
      return yield* slicesOf(readAt);
    }),
  );

// Every slice's UUID; none when the file is missing, unreadable or not Mach-O.
export const machOUuids = Effect.fn("machOUuids")(function* (path: string) {
  return yield* readSlices(path).pipe(Effect.orElseSucceed((): Array<SliceUuid> => []));
});
