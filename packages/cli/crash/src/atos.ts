import { join } from "node:path";
import { Effect } from "effect";
import { Xcrun } from "@warmbuild/xcode/xcrun";
import type { DebugFiles } from "./debug-files.ts";
import { hex, type Resolved } from "./ips.ts";
import type { IpsImage } from "./ips-schema.ts";

const DEFAULT_ARCH = "arm64";
const HEX_ADDRESS = /^0x[0-9a-f]+$/i;

export interface WantedImage {
  readonly report: number;
  readonly index: number;
  readonly image: IpsImage;
  readonly offsets: ReadonlyArray<number>;
}

type Lookups = Array<Resolved | undefined>;

interface ImageResult {
  readonly resolved: Lookups;
  readonly ranDsymutil: boolean;
}

const parseAtos = (line: string): Resolved | undefined => {
  const trimmed = line.trim();
  if (!trimmed || HEX_ADDRESS.test(trimmed)) return undefined;
  const withLine = /^(.*) \(in (.+?)\) \(([^()]+):(\d+)\)$/.exec(trimmed);
  if (withLine) {
    const file = withLine[3]!.split("/").pop()!;
    return { symbol: withLine[1]!, file, line: Number(withLine[4]) };
  }
  const named = /^(.*) \(in (.+?)\)(?: \+ \d+)?$/.exec(trimmed);
  if (named && !HEX_ADDRESS.test(named[1]!)) return { symbol: named[1]!, file: null, line: null };
  return undefined;
};

const atos = (file: string, image: IpsImage, offsets: ReadonlyArray<number>) =>
  Effect.gen(function* () {
    const xcrun = yield* Xcrun;
    const base = image.base ?? 0;
    const addresses = offsets.map((offset) => hex(base + offset));
    const arch = image.arch ?? DEFAULT_ARCH;
    const args = ["atos", "-o", file, "-arch", arch, "-l", hex(base), ...addresses];
    const output = yield* xcrun.run(args);
    if (output === undefined) return undefined;
    const lines = output.split("\n");
    const resolved: Lookups = offsets.map((_, index) => parseAtos(lines[index] ?? ""));
    return resolved;
  });

const withLines = (resolved: Lookups | undefined) =>
  resolved !== undefined && resolved.every((entry) => entry?.file);

const merge = (answers: ReadonlyArray<Lookups>): Lookups => {
  const merged: Lookups = [];
  for (const answer of answers) {
    answer.forEach((entry, index) => {
      if (entry) merged[index] = entry;
    });
  }
  return merged;
};

const linkedDsym = (wanted: WantedImage, binary: string, tmp: string) =>
  Effect.gen(function* () {
    const xcrun = yield* Xcrun;
    const out = join(tmp, `${wanted.image.uuid!.toLowerCase()}.dSYM`);
    const arch = wanted.image.arch ?? DEFAULT_ARCH;
    const linked = yield* xcrun.run(["dsymutil", binary, "--arch", arch, "-o", out]);
    if (linked === undefined) return undefined;
    return join(out, "Contents/Resources/DWARF", binary.split("/").pop()!);
  });

export const symbolicateImage = (wanted: WantedImage, files: DebugFiles, tmp: string) =>
  Effect.gen(function* () {
    const answers: Array<Lookups> = [];
    const ask = (file: string) =>
      Effect.map(atos(file, wanted.image, wanted.offsets), (answer) => {
        if (answer) answers.push(answer);
        return answer;
      });
    const done = (ranDsymutil: boolean): ImageResult => ({ resolved: merge(answers), ranDsymutil });
    if (files.dsym) {
      const fromDsym = yield* ask(files.dsym);
      if (withLines(fromDsym) || !files.binary) return done(false);
    }
    if (!files.binary) return done(false);
    const fromBinary = yield* ask(files.binary);
    if (withLines(fromBinary) || files.dsym) return done(false);
    const linked = yield* linkedDsym(wanted, files.binary, tmp);
    if (linked === undefined) return done(false);
    yield* ask(linked);
    return done(true);
  });
