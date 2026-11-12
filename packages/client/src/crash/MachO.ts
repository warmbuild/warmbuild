import { closeSync, openSync, readSync } from "node:fs";

// The UUIDs of a Mach-O file's slices (thin or universal), read from its load commands: what a crash
// report's image UUID is matched against to find the binary or dSYM that built it.

const CPU: Record<number, string> = { 0x0100000c: "arm64", 0x01000007: "x86_64", 0x0200000c: "arm64_32" };
const LC_UUID = 0x1b;
const HEADER_BYTES = 64 * 1024;

const read = (fd: number, offset: number, length: number) => {
  const buf = Buffer.alloc(length);
  const n = readSync(fd, buf, 0, length, offset);
  return buf.subarray(0, n);
};

const uuidString = (b: Buffer) => {
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};

const thin = (fd: number, offset: number): { arch: string; uuid: string } | undefined => {
  const h = read(fd, offset, HEADER_BYTES);
  if (h.length < 32) return undefined;
  const magic = h.readUInt32LE(0);
  if (magic !== 0xfeedfacf && magic !== 0xfeedface) return undefined;
  const arch = CPU[h.readUInt32LE(4)] ?? `cpu${h.readUInt32LE(4)}`;
  const ncmds = h.readUInt32LE(16);
  let p = magic === 0xfeedfacf ? 32 : 28;
  for (let i = 0; i < ncmds && p + 8 <= h.length; i++) {
    const cmd = h.readUInt32LE(p);
    const size = h.readUInt32LE(p + 4);
    if (cmd === LC_UUID && p + 24 <= h.length) return { arch, uuid: uuidString(h.subarray(p + 8, p + 24)) };
    if (size < 8) return undefined;
    p += size;
  }
  return undefined;
};

export const machOUuids = (path: string): Array<{ arch: string; uuid: string }> => {
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    const h = read(fd, 0, 8);
    if (h.length < 8) return [];
    const magic = h.readUInt32BE(0);
    if (magic === 0xcafebabe || magic === 0xcafebabf) {
      const wide = magic === 0xcafebabf;
      const count = Math.min(h.readUInt32BE(4), 16);
      const table = read(fd, 8, count * (wide ? 32 : 20));
      const out: Array<{ arch: string; uuid: string }> = [];
      for (let i = 0; i < count; i++) {
        const e = i * (wide ? 32 : 20);
        if (e + (wide ? 16 : 12) > table.length) break;
        const offset = wide ? Number(table.readBigUInt64BE(e + 8)) : table.readUInt32BE(e + 8);
        const slice = thin(fd, offset);
        if (slice) out.push(slice);
      }
      return out;
    }
    const one = thin(fd, 0);
    return one ? [one] : [];
  } catch {
    return [];
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
};
