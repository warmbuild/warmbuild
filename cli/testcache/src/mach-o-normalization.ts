// Two clean builds of one commit must hash the same, so the fields the linker fills from the build
// machine's state are zeroed: object-file mtimes in the debug map (N_OSO), the UUID derived from
// them and the code signature computed over both.

const MH_MAGIC_64 = 0xfeedfacf;
const FAT_MAGIC = 0xcafebabe;
const FAT_MAGIC_64 = 0xcafebabf;
const LC_SYMTAB = 0x2;
const LC_UUID = 0x1b;
const LC_CODE_SIGNATURE = 0x1d;
const N_OSO = 0x66;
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
