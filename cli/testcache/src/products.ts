import { createHash } from "node:crypto";
import { basename, join, normalize } from "node:path";
import { Effect, FileSystem } from "effect";
import type { PlatformError } from "effect/PlatformError";
import { readBytesIfPresent } from "@warmbuild/core/files";

// Content hashes of built products, for test-result cache keys. Two clean builds of one commit
// must hash the same, so what tools write from the build machine's state is left out: the
// modification times of object files in the debug map (N_OSO), the UUID derived from them, and the
// code signature computed over both; the order App Intents metadata lists sets in; and in a Metal
// library with debug info (which holds the random name the Metal toolchain is mounted under), the
// bitcode, which is keyed by its sources instead.

const MH_MAGIC_64 = 0xfeedfacf;
const FAT_MAGIC = 0xcafebabe;
const FAT_MAGIC_64 = 0xcafebabf;
const LC_SYMTAB = 0x2;
const LC_UUID = 0x1b;
const LC_CODE_SIGNATURE = 0x1d;
const N_OSO = 0x66;
// The high bit of a load command marks it required by dyld; the kind is the rest.
const LC_REQ_DYLD = 0x80000000;
const MACH_HEADER_64_SIZE = 32;
const LOAD_COMMAND_HEADER_SIZE = 8;
const NLIST_64_SIZE = 16;
const UUID_SIZE = 16;
const FAT_ARCH_SIZE = 20;
const FAT_ARCH_64_SIZE = 32;
const FAT_HEADER_SIZE = 8;
// Java class files share 0xcafebabe; a fat header has few architectures.
const MAX_FAT_ARCHITECTURES = 20;

// Zeroes the n_value (the object file's mtime) of every N_OSO symbol.
const clearObjectTimes = (buf: Buffer, slice: number, command: number) => {
  const symbolOffset = buf.readUInt32LE(command + 8);
  const symbolCount = buf.readUInt32LE(command + 12);
  for (let index = 0; index < symbolCount; index++) {
    const entry = slice + symbolOffset + index * NLIST_64_SIZE;
    if (entry + NLIST_64_SIZE > buf.length) return;
    if (buf.readUInt8(entry + 4) === N_OSO) buf.fill(0, entry + 8, entry + NLIST_64_SIZE);
  }
};

const clearCodeSignature = (buf: Buffer, slice: number, command: number) => {
  const offset = slice + buf.readUInt32LE(command + 8);
  const size = buf.readUInt32LE(command + 12);
  buf.fill(0, offset, Math.min(buf.length, offset + size));
};

const clearUuid = (buf: Buffer, command: number) => {
  const start = command + LOAD_COMMAND_HEADER_SIZE;
  if (start + UUID_SIZE <= buf.length) buf.fill(0, start, start + UUID_SIZE);
};

const clearLoadCommand = (buf: Buffer, slice: number, command: number) => {
  const kind = buf.readUInt32LE(command) & ~LC_REQ_DYLD;
  if (kind === LC_UUID) clearUuid(buf, command);
  if (kind === LC_SYMTAB) clearObjectTimes(buf, slice, command);
  if (kind === LC_CODE_SIGNATURE) clearCodeSignature(buf, slice, command);
};

// Zeroes those fields in the 64-bit Mach-O slice at `slice`, in place.
const normalizeSlice = (buf: Buffer, slice: number, size: number) => {
  if (slice + MACH_HEADER_64_SIZE > buf.length) return;
  if (buf.readUInt32LE(slice) !== MH_MAGIC_64) return;
  const commandCount = buf.readUInt32LE(slice + 16);
  let command = slice + MACH_HEADER_64_SIZE;
  for (let index = 0; index < commandCount; index++) {
    if (command + LOAD_COMMAND_HEADER_SIZE > slice + size) return;
    const length = buf.readUInt32LE(command + 4);
    if (length < LOAD_COMMAND_HEADER_SIZE) return;
    clearLoadCommand(buf, slice, command);
    command += length;
  }
};

// Where each architecture's slice of a universal binary lies.
const fatSlices = (data: Buffer, wide: boolean) => {
  const count = data.readUInt32BE(4);
  const entrySize = wide ? FAT_ARCH_64_SIZE : FAT_ARCH_SIZE;
  const slices: Array<{ readonly offset: number; readonly size: number }> = [];
  for (let index = 0; index < count; index++) {
    const entry = FAT_HEADER_SIZE + index * entrySize;
    if (entry + entrySize > data.length) break;
    const offset = wide ? Number(data.readBigUInt64BE(entry + 8)) : data.readUInt32BE(entry + 8);
    const size = wide ? Number(data.readBigUInt64BE(entry + 16)) : data.readUInt32BE(entry + 12);
    slices.push({ offset, size });
  }
  return slices;
};

const isFat = (magic: number) => magic === FAT_MAGIC || magic === FAT_MAGIC_64;

// A copy of a Mach-O file with those fields zeroed; any other file unchanged.
export const normalized = (data: Buffer): Buffer => {
  if (data.length < FAT_HEADER_SIZE) return data;
  if (data.readUInt32LE(0) === MH_MAGIC_64) {
    const copy = Buffer.from(data);
    normalizeSlice(copy, 0, copy.length);
    return copy;
  }
  const magic = data.readUInt32BE(0);
  if (!isFat(magic)) return data;
  const architectures = data.readUInt32BE(4);
  if (architectures === 0 || architectures > MAX_FAT_ARCHITECTURES) return data;
  const copy = Buffer.from(data);
  for (const slice of fatSlices(copy, magic === FAT_MAGIC_64)) {
    normalizeSlice(copy, slice.offset, slice.size);
  }
  return copy;
};

// A cryptex (the Metal toolchain, a Simulator runtime) is mounted under a random six-character
// suffix.
const CRYPTEX = /(cryptexd\/mnt\/[^/\0]+?\.)[A-Za-z0-9]{6}(?=\/)/g;

const compareJson = (a: unknown, b: unknown) => {
  const left = JSON.stringify(a);
  const right = JSON.stringify(b);
  if (left < right) return -1;
  return left > right ? 1 : 0;
};

const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical).sort(compareJson);
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return Object.fromEntries(keys.map((key) => [key, canonical(record[key])]));
  }
  return value;
};

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

// appintentsmetadataprocessor writes the same metadata with sets in any order. The metadata comes
// from the compiled Swift code, so order carries nothing the binary does not.
const appIntentsMetadata = (data: Buffer): Buffer => {
  const json = parseJson(data.toString("utf8"));
  if (json === undefined) return data;
  return Buffer.from(JSON.stringify(canonical(json)));
};

const SOURCE_PATH = /^[A-Za-z0-9_.+\-/ ]+?\.(metal|h|hh|hpp|inc|metalh)/;
// Embedded sources (bzip2 streams) up to the next ENDT tag, and each function's hash of its
// bitcode, which holds the mount.
const EMBEDDED_SOURCES = /BZh[1-9]1AY&SY[\s\S]*?(?=ENDT)/g;
const BITCODE_HASH = /HASH \x00[\s\S]{32}/g;
// Printable runs this long are the library's strings: compiler version, options, names, paths.
const PRINTABLE_RUN = /[\x20-\x7e]{8,}/g;
const DERIVED_DATA_PATH = /\S*\/Build\/(Intermediates\.noindex|Products)\//g;

// What a Metal library with debug info says about itself: its strings, with mounts made stable,
// and the sources below the checkout it names (relative to `root`, the checkout with a slash).
export interface MetalStrings {
  readonly root: string;
  readonly strings: ReadonlyArray<string>;
  readonly sources: ReadonlyArray<string>;
}

export const metalStrings = (data: Buffer, workspace: string): MetalStrings => {
  const text = data
    .toString("latin1")
    .replace(EMBEDDED_SOURCES, "")
    .replace(BITCODE_HASH, "HASH ");
  const strings = new Set<string>();
  for (const match of text.matchAll(PRINTABLE_RUN)) strings.add(match[0].replace(CRYPTEX, "$1"));
  const root = `${normalize(workspace).replace(/\/$/, "")}/`;
  const sources = new Set<string>();
  for (const value of strings) {
    for (const part of value.split(root).slice(1)) {
      const source = SOURCE_PATH.exec(part)?.[0];
      if (source) sources.add(source);
    }
  }
  return { root, strings: [...strings], sources: [...sources].sort() };
};

// The key material of such a library: its strings with the checkout and DerivedData made
// placeholders, and each source's content hash ("missing" when it could not be read).
export const metalKey = (
  metal: MetalStrings,
  sourceHashes: ReadonlyMap<string, string>,
): Buffer => {
  const material = metal.strings
    .map((value) =>
      value
        .split(metal.root)
        .join("$WORKSPACE/")
        .replace(DERIVED_DATA_PATH, "$DERIVED/$1/"),
    )
    .sort();
  for (const source of metal.sources) {
    material.push(`source ${source} ${sourceHashes.get(source) ?? "missing"}`);
  }
  return Buffer.from(material.join("\n"));
};

const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

const sourceHash = (path: string) =>
  Effect.gen(function* () {
    const bytes = yield* readBytesIfPresent(path);
    return bytes === undefined ? undefined : sha256(bytes);
  });

// A Metal library with debug info names its sources by absolute path below the checkout: its key is
// its strings (compiler version and options, function names, with mounts and paths made relative)
// and those sources' contents. Without such paths (no debug info) its bytes, which are then stable.
export const metalLibrary = Effect.fn("metalLibrary")(function* (
  data: Buffer,
  workspace: string | undefined,
) {
  const bytes = Buffer.from(data.toString("latin1").replace(CRYPTEX, "$1"), "latin1");
  if (!workspace) return bytes;
  const metal = metalStrings(data, workspace);
  if (metal.sources.length === 0) return bytes;
  const hashes = new Map<string, string>();
  for (const source of metal.sources) {
    const hash = yield* sourceHash(join(metal.root, source));
    if (hash !== undefined) hashes.set(source, hash);
  }
  return metalKey(metal, hashes);
});

export interface TreeOptions {
  // Directories left out, by path relative to the product (e.g. other test bundles in PlugIns).
  readonly skip?: (relative: string) => boolean;
  // The checkout, for Metal libraries that name their sources.
  readonly workspace?: string;
  // File hashes by path, shared by the targets of one plan (they hash the same app).
  readonly memo?: Map<string, string>;
}

const APP_INTENTS_METADATA = /\.appintents\/[^/]+\.(actionsdata|packagedata)$/;

// What a file's hash is taken over: see the top of this file.
export const contentOf = (path: string, data: Buffer, workspace?: string) => {
  if (path.endsWith(".metallib")) return metalLibrary(data, workspace);
  if (APP_INTENTS_METADATA.test(path)) return Effect.succeed(appIntentsMetadata(data));
  return Effect.succeed(normalized(data));
};

const fileHash = (path: string, options: TreeOptions) =>
  Effect.gen(function* () {
    const known = options.memo?.get(path);
    if (known) return known;
    const fileSystem = yield* FileSystem.FileSystem;
    const data = Buffer.from(yield* fileSystem.readFile(path));
    const hash = sha256(yield* contentOf(path, data, options.workspace));
    options.memo?.set(path, hash);
    return hash;
  });

type TreeEntry = readonly [string, string];

const EXECUTABLE_BITS = 0o111;

const childPath = (relative: string, name: string) => (relative ? `${relative}/${name}` : name);

// The entries below `path`, named by `relative`, in name order.
const walkTree = (
  path: string,
  relative: string,
  options: TreeOptions,
): Effect.Effect<Array<TreeEntry>, PlatformError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const info = yield* fileSystem.lstat(path);
    if (info.type === "SymbolicLink") {
      const destination = yield* fileSystem.readLink(path);
      return [[relative, `link:${destination}`]];
    }
    if (info.type === "File") {
      const executable = info.mode & EXECUTABLE_BITS ? "x" : "-";
      return [[relative, `${executable}${yield* fileHash(path, options)}`]];
    }
    if (info.type !== "Directory") return [];
    if (relative && options.skip?.(relative)) return [];
    const names = (yield* fileSystem.readDirectory(path)).sort();
    const children = yield* Effect.forEach(names, (name) =>
      walkTree(join(path, name), childPath(relative, name), options),
    );
    return children.flat();
  });

// One hash over a file or directory tree: relative paths, executable bits, symlink targets and
// normalized contents. The second value lists the files, for comparing two builds.
export const treeHash = Effect.fn("treeHash")(function* (root: string, options: TreeOptions = {}) {
  const files = yield* walkTree(root, "", options);
  const hash = createHash("sha256");
  for (const [path, value] of files) hash.update(`${path}\0${value}\n`);
  const listed: ReadonlyArray<TreeEntry> = files.length ? files : [[basename(root), "missing"]];
  return { hash: hash.digest("hex"), files: listed };
});
