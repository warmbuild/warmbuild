import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { basename, join } from "node:path";

// Content hashes of built products, for test-result cache keys. Two clean builds of one commit
// must hash the same, so what the linker writes from the build machine's state is left out: the
// modification times of object files in the debug map (N_OSO), the UUID derived from them, and the
// code signature computed over both.

const MH_MAGIC_64 = 0xfeedfacf;
const FAT_MAGIC = 0xcafebabe;
const FAT_MAGIC_64 = 0xcafebabf;
const LC_SYMTAB = 0x2;
const LC_UUID = 0x1b;
const LC_CODE_SIGNATURE = 0x1d;
const N_OSO = 0x66;

const normalizeSlice = (buf: Buffer, at: number, size: number) => {
  if (at + 32 > buf.length || buf.readUInt32LE(at) !== MH_MAGIC_64) return;
  const ncmds = buf.readUInt32LE(at + 16);
  let cmd = at + 32;
  for (let i = 0; i < ncmds && cmd + 8 <= at + size; i++) {
    const kind = buf.readUInt32LE(cmd) & 0x7fffffff;
    const len = buf.readUInt32LE(cmd + 4);
    if (len < 8) return;
    if (kind === LC_UUID && cmd + 24 <= buf.length) buf.fill(0, cmd + 8, cmd + 24);
    else if (kind === LC_SYMTAB) {
      const symoff = buf.readUInt32LE(cmd + 8);
      const nsyms = buf.readUInt32LE(cmd + 12);
      for (let s = 0; s < nsyms; s++) {
        const e = at + symoff + s * 16;
        if (e + 16 > buf.length) break;
        if (buf.readUInt8(e + 4) === N_OSO) buf.fill(0, e + 8, e + 16);
      }
    } else if (kind === LC_CODE_SIGNATURE) {
      const off = at + buf.readUInt32LE(cmd + 8);
      const n = buf.readUInt32LE(cmd + 12);
      buf.fill(0, off, Math.min(buf.length, off + n));
    }
    cmd += len;
  }
};

// A copy of a Mach-O file with those fields zeroed; any other file unchanged.
export const normalized = (data: Buffer): Buffer => {
  if (data.length < 8) return data;
  const magicBE = data.readUInt32BE(0);
  if (data.readUInt32LE(0) === MH_MAGIC_64) {
    const copy = Buffer.from(data);
    normalizeSlice(copy, 0, copy.length);
    return copy;
  }
  if (magicBE === FAT_MAGIC || magicBE === FAT_MAGIC_64) {
    // Java class files share 0xcafebabe; a fat header has few architectures.
    const n = data.readUInt32BE(4);
    if (n === 0 || n > 20) return data;
    const copy = Buffer.from(data);
    const wide = magicBE === FAT_MAGIC_64;
    for (let i = 0; i < n; i++) {
      const e = 8 + i * (wide ? 32 : 20);
      if (e + (wide ? 32 : 20) > copy.length) break;
      const offset = wide ? Number(copy.readBigUInt64BE(e + 8)) : copy.readUInt32BE(e + 8);
      const size = wide ? Number(copy.readBigUInt64BE(e + 16)) : copy.readUInt32BE(e + 12);
      normalizeSlice(copy, offset, size);
    }
    return copy;
  }
  return data;
};

export interface TreeOptions {
  // Directories left out, by path relative to the product (e.g. other test bundles in PlugIns).
  readonly skip?: (relative: string) => boolean;
  // File hashes by path, shared by the targets of one plan (they hash the same app).
  readonly memo?: Map<string, string>;
}

const fileHash = (path: string, memo: Map<string, string> | undefined): string => {
  const known = memo?.get(path);
  if (known) return known;
  const h = createHash("sha256").update(normalized(readFileSync(path))).digest("hex");
  memo?.set(path, h);
  return h;
};

// One hash over a file or directory tree: relative paths, executable bits, symlink targets and
// normalized contents. The second value lists the files, for comparing two builds.
export const treeHash = (root: string, options: TreeOptions = {}): { readonly hash: string; readonly files: Array<readonly [string, string]> } => {
  const files: Array<readonly [string, string]> = [];
  const walk = (path: string, relative: string) => {
    const st = lstatSync(path);
    if (st.isSymbolicLink()) files.push([relative, `link:${readlinkSync(path)}`]);
    else if (st.isDirectory()) {
      if (relative && options.skip?.(relative)) return;
      for (const name of readdirSync(path).sort()) walk(join(path, name), relative ? `${relative}/${name}` : name);
    } else if (st.isFile()) files.push([relative, `${st.mode & 0o111 ? "x" : "-"}${fileHash(path, options.memo)}`]);
  };
  walk(root, "");
  const h = createHash("sha256");
  for (const [p, v] of files) h.update(`${p}\0${v}\n`);
  return { hash: h.digest("hex"), files: files.length ? files : [[basename(root), "missing"]] };
};
