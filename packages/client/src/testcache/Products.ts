import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { basename, join, normalize } from "node:path";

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

// A cryptex (the Metal toolchain, a Simulator runtime) is mounted under a random six-character suffix.
const CRYPTEX = /(cryptexd\/mnt\/[^/\0]+?\.)[A-Za-z0-9]{6}(?=\/)/g;

const canonical = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(canonical).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : JSON.stringify(a) > JSON.stringify(b) ? 1 : 0));
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical((v as Record<string, unknown>)[k])]));
  return v;
};

// appintentsmetadataprocessor writes the same metadata with sets in any order. The metadata comes
// from the compiled Swift code, so order carries nothing the binary does not.
const appIntentsMetadata = (data: Buffer): Buffer => {
  try {
    return Buffer.from(JSON.stringify(canonical(JSON.parse(data.toString("utf8")))));
  } catch {
    return data;
  }
};

const SOURCE = /\.(metal|h|hh|hpp|inc|metalh)$/;

// A Metal library with debug info names its sources by absolute path below the checkout: its key is
// its strings (compiler version and options, function names, with mounts and paths made relative)
// and those sources' contents. Without such paths (no debug info) its bytes, which are then stable.
export const metalLibrary = (data: Buffer, workspace: string | undefined): Buffer => {
  const bytes = Buffer.from(data.toString("latin1").replace(CRYPTEX, "$1"), "latin1");
  if (!workspace) return bytes;
  // Left out: bzip2 streams (embedded sources) up to the next ENDT tag, and each function's hash of
  // its bitcode, which holds the mount.
  const text = data
    .toString("latin1")
    .replace(/BZh[1-9]1AY&SY[\s\S]*?(?=ENDT)/g, "")
    .replace(/HASH \x00[\s\S]{32}/g, "HASH ");
  const strings = new Set<string>();
  for (const m of text.matchAll(/[\x20-\x7e]{8,}/g)) strings.add(m[0].replace(CRYPTEX, "$1"));
  const root = `${normalize(workspace).replace(/\/$/, "")}/`;
  const sources = new Set<string>();
  for (const s of strings) {
    for (const part of s.split(root).slice(1)) {
      const m = /^[A-Za-z0-9_.+\-/ ]+?\.(metal|h|hh|hpp|inc|metalh)/.exec(part);
      if (m && SOURCE.test(m[0])) sources.add(m[0]);
    }
  }
  if (sources.size === 0) return bytes;
  const material = [...strings].map((s) => s.split(root).join("$WORKSPACE/").replace(/\S*\/Build\/(Intermediates\.noindex|Products)\//g, "$DERIVED/$1/")).sort();
  for (const src of [...sources].sort()) {
    let content = "missing";
    try {
      content = createHash("sha256").update(readFileSync(join(root, src))).digest("hex");
    } catch {}
    material.push(`source ${src} ${content}`);
  }
  return Buffer.from(material.join("\n"));
};

export interface TreeOptions {
  // Directories left out, by path relative to the product (e.g. other test bundles in PlugIns).
  readonly skip?: (relative: string) => boolean;
  // The checkout, for Metal libraries that name their sources.
  readonly workspace?: string;
  // File hashes by path, shared by the targets of one plan (they hash the same app).
  readonly memo?: Map<string, string>;
}

export const contentOf = (path: string, data: Buffer, workspace?: string): Buffer => {
  if (path.endsWith(".metallib")) return metalLibrary(data, workspace);
  if (/\.appintents\/[^/]+\.(actionsdata|packagedata)$/.test(path)) return appIntentsMetadata(data);
  return normalized(data);
};

const fileHash = (path: string, options: TreeOptions): string => {
  const known = options.memo?.get(path);
  if (known) return known;
  const h = createHash("sha256").update(contentOf(path, readFileSync(path), options.workspace)).digest("hex");
  options.memo?.set(path, h);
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
    } else if (st.isFile()) files.push([relative, `${st.mode & 0o111 ? "x" : "-"}${fileHash(path, options)}`]);
  };
  walk(root, "");
  const h = createHash("sha256");
  for (const [p, v] of files) h.update(`${p}\0${v}\n`);
  return { hash: h.digest("hex"), files: files.length ? files : [[basename(root), "missing"]] };
};
