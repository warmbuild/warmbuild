import { join, normalize } from "node:path";
import { Effect } from "effect";
import { readBytesIfPresent } from "@warmbuild/core/files";
import { sha256 } from "./sha256.ts";

const RANDOM_CRYPTEX_MOUNT_SUFFIX = /(cryptexd\/mnt\/[^/\0]+?\.)[A-Za-z0-9]{6}(?=\/)/g;

const SOURCE_PATH = /^[A-Za-z0-9_.+\-/ ]+?\.(metal|h|hh|hpp|inc|metalh)/;
const EMBEDDED_SOURCES = /BZh[1-9]1AY&SY[\s\S]*?(?=ENDT)/g;
const NUL = String.fromCharCode(0);
const BITCODE_HASH = new RegExp(`HASH ${NUL}[\\s\\S]{32}`, "g");
const PRINTABLE_RUN = /[\x20-\x7e]{8,}/g;
const DERIVED_DATA_PATH = /\S*\/Build\/(Intermediates\.noindex|Products)\//g;

export interface MetalStrings {
  readonly root: string;
  readonly strings: ReadonlyArray<string>;
  readonly sources: ReadonlyArray<string>;
}

export const metalStrings = (data: Buffer, workspace: string): MetalStrings => {
  const text = data.toString("latin1").replace(EMBEDDED_SOURCES, "").replace(BITCODE_HASH, "HASH ");
  const strings = new Set<string>();
  for (const match of text.matchAll(PRINTABLE_RUN))
    strings.add(match[0].replace(RANDOM_CRYPTEX_MOUNT_SUFFIX, "$1"));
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

export const metalKey = (
  metal: MetalStrings,
  sourceHashes: ReadonlyMap<string, string>,
): Buffer => {
  const material = metal.strings
    .map((value) =>
      value.split(metal.root).join("$WORKSPACE/").replace(DERIVED_DATA_PATH, "$DERIVED/$1/"),
    )
    .sort();
  for (const source of metal.sources) {
    material.push(`source ${source} ${sourceHashes.get(source) ?? "missing"}`);
  }
  return Buffer.from(material.join("\n"));
};

const sourceHash = (path: string) =>
  Effect.gen(function* () {
    const bytes = yield* readBytesIfPresent(path);
    return bytes === undefined ? undefined : sha256(bytes);
  });

// A Metal library with debug info holds the random path the Metal toolchain is mounted under, so it
// is keyed by its strings and its sources' contents instead of its bitcode.
export const metalLibrary = Effect.fn("metalLibrary")(function* (
  data: Buffer,
  workspace: string | undefined,
) {
  const bytes = Buffer.from(
    data.toString("latin1").replace(RANDOM_CRYPTEX_MOUNT_SUFFIX, "$1"),
    "latin1",
  );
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
