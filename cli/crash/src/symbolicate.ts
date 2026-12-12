import { join } from "node:path";
import type { SymbolicationStatus } from "@warmbuild/api/Crashes";
import { Clock, Effect, FileSystem } from "effect";
import { home } from "@warmbuild/core/environment-variables";
import { namesIn } from "@warmbuild/core/files";
import { Xcrun } from "@warmbuild/xcode/xcrun";
import {
  crashingFrames,
  frameKey,
  isOwnImage,
  type Ips,
  type IpsImage,
  type Resolved,
} from "./ips.ts";
import { machOUuids } from "./mach-o.ts";

// Names the job's own frames with file and line on the runner, so nothing but text leaves it. atos
// reads a dSYM when the build made one (DEBUG_INFORMATION_FORMAT = dwarf-with-dsym, Release) or
// the binary's debug map, which points at the object files still in DerivedData (Debug, dwarf).
// When atos finds no lines in a binary, dsymutil links its debug map into a dSYM first; only for
// images that crashed, only after a crash.

export interface SymbolicateOptions {
  // Build/Products directories of the job's DerivedData.
  readonly products: ReadonlyArray<string>;
  // Where dsymutil may write.
  readonly tmp: string;
}

export interface ReportSymbols {
  // What atos found, keyed by frameKey.
  readonly lookup: Map<string, Resolved>;
  readonly status: SymbolicationStatus;
  readonly note: string;
}

export interface Symbolicated {
  // Per report, in the order given.
  readonly reports: ReadonlyArray<ReportSymbols>;
  readonly ms: number;
  readonly dsymutil: boolean;
}

// ---- Finding the binaries and dSYMs

// A products directory of a big app holds tens of thousands of files; past this, stop looking.
const MAX_FILES = 20_000;
// Frameworks and apps nest a few levels; deeper is not where Xcode puts products.
const MAX_SEARCH_DEPTH = 8;
const SKIP = new Set(["Headers", "Modules", "_CodeSignature", "Resources", "PrivateHeaders"]);

interface Candidates {
  readonly binaries: Array<string>;
  readonly dsyms: Array<string>;
  seen: number;
}

const isDirectory = (path: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const info = yield* Effect.option(fileSystem.stat(path));
    if (info._tag === "None") return undefined;
    return info.value.type === "Directory";
  });

const walkProducts = (
  dir: string,
  depth: number,
  inDsym: boolean,
  names: ReadonlySet<string>,
  found: Candidates,
): Effect.Effect<void, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    if (depth > MAX_SEARCH_DEPTH || found.seen > MAX_FILES) return;
    for (const name of yield* namesIn(dir)) {
      found.seen++;
      const path = join(dir, name);
      if (name.endsWith(".dSYM")) {
        yield* walkProducts(join(path, "Contents/Resources/DWARF"), depth + 1, true, names, found);
        continue;
      }
      const directory = yield* isDirectory(path);
      if (directory === undefined) continue;
      if (directory) {
        if (!SKIP.has(name)) yield* walkProducts(path, depth + 1, inDsym, names, found);
      } else if (inDsym) found.dsyms.push(path);
      else if (names.has(name)) found.binaries.push(path);
    }
  });

// Files named after one of `names`, and DWARF files of dSYMs, below the products.
export const findCandidates = Effect.fn("findCandidates")(function* (
  roots: ReadonlyArray<string>,
  names: ReadonlySet<string>,
) {
  const found: Candidates = { binaries: [], dsyms: [], seen: 0 };
  for (const root of roots) yield* walkProducts(root, 0, false, names, found);
  return { binaries: found.binaries, dsyms: found.dsyms };
});

interface DebugFiles {
  readonly dsym?: string;
  readonly binary?: string;
}

// Per image UUID: a dSYM that has it, and the first binary that has it.
const debugFilesByUuid = (dsyms: ReadonlyArray<string>, binaries: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const byUuid = new Map<string, DebugFiles>();
    for (const dsym of dsyms) {
      for (const slice of yield* machOUuids(dsym)) {
        byUuid.set(slice.uuid, { ...byUuid.get(slice.uuid), dsym });
      }
    }
    for (const binary of binaries) {
      for (const slice of yield* machOUuids(binary)) {
        const files = byUuid.get(slice.uuid) ?? {};
        if (!files.binary) byUuid.set(slice.uuid, { ...files, binary });
      }
    }
    return byUuid;
  });

// ---- atos and dsymutil

const DEFAULT_ARCH = "arm64";
const HEX_ADDRESS = /^0x[0-9a-f]+$/i;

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

const hex = (value: number) => `0x${value.toString(16)}`;

type Lookups = Array<Resolved | undefined>;

// One atos call per image: every address of the report in that image, in order.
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

// ---- Per image

// The job's own images that frames of one report point into, with the offsets they point at.
interface WantedImage {
  readonly report: number;
  readonly index: number;
  readonly image: IpsImage;
  readonly offsets: ReadonlyArray<number>;
}

const framesOf = (ips: Ips) => [
  ...(ips.body.lastExceptionBacktrace ?? []),
  ...(ips.body.threads ?? []).flatMap((thread) => thread.frames ?? []),
];

const wantedImagesOf = (ips: Ips, report: number): Array<WantedImage> => {
  const images = ips.body.usedImages ?? [];
  const offsets = new Map<number, Set<number>>();
  for (const frame of framesOf(ips)) {
    const image = images[frame.imageIndex ?? -1];
    if (!image?.uuid || !isOwnImage(image)) continue;
    const ofImage = offsets.get(frame.imageIndex!) ?? new Set<number>();
    ofImage.add(frame.imageOffset ?? 0);
    offsets.set(frame.imageIndex!, ofImage);
  }
  return [...offsets].map(([index, ofImage]) => ({
    report,
    index,
    image: images[index]!,
    offsets: [...ofImage],
  }));
};

// The installed copy in the Simulator has the same debug map; the report anonymizes the home
// directory as /Users/USER.
const installedCopies = (wanted: ReadonlyArray<WantedImage>, homeDir: string) =>
  wanted
    .map((entry) => (entry.image.path ?? "").replace(/^\/Users\/USER\//, `${homeDir}/`))
    .filter((path) => path.startsWith("/"));

interface ImageResult {
  readonly resolved: Lookups;
  readonly ranDsymutil: boolean;
}

// A dSYM's lines when it has them all; else the binary's (its debug map); with neither giving
// lines and no dSYM, dsymutil links the debug map and atos asks again. Every answer is kept, later
// ones over earlier ones.
const symbolicateImage = (wanted: WantedImage, files: DebugFiles, tmp: string) =>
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

// Later answers win where they found something.
const merge = (answers: ReadonlyArray<Lookups>): Lookups => {
  const merged: Lookups = [];
  for (const answer of answers) {
    answer.forEach((entry, index) => {
      if (entry) merged[index] = entry;
    });
  }
  return merged;
};

// The DWARF file of a dSYM dsymutil links from the binary's debug map, or undefined when it fails.
const linkedDsym = (wanted: WantedImage, binary: string, tmp: string) =>
  Effect.gen(function* () {
    const xcrun = yield* Xcrun;
    const out = join(tmp, `${wanted.image.uuid!.toLowerCase()}.dSYM`);
    const arch = wanted.image.arch ?? DEFAULT_ARCH;
    const linked = yield* xcrun.run(["dsymutil", binary, "--arch", arch, "-o", out]);
    if (linked === undefined) return undefined;
    return join(out, "Contents/Resources/DWARF", binary.split("/").pop()!);
  });

// ---- Per report

// Over the report's crashing frames in the job's own images.
const statusOf = (ips: Ips, lookup: ReadonlyMap<string, Resolved>): SymbolicationStatus => {
  let own = 0;
  let lines = 0;
  let named = 0;
  const images = ips.body.usedImages ?? [];
  for (const frame of crashingFrames(ips.body)) {
    const image = images[frame.imageIndex ?? -1];
    if (!image || !isOwnImage(image)) continue;
    own++;
    const found = lookup.get(frameKey(frame));
    if (found?.file || frame.sourceLine) lines++;
    else if (found?.symbol || frame.symbol) named++;
  }
  if (own === 0) return "none";
  if (lines === own) return "full";
  if (lines > 0) return "partial";
  return named > 0 ? "names" : "none";
};

// Images named in a note about a report's missing files.
const MAX_MISSING_NAMED = 3;

const noteOf = (missing: ReadonlyArray<string>, ranDsymutil: boolean) =>
  [
    missing.length > 0
      ? `no binary or dSYM in DerivedData for ${missing.slice(0, MAX_MISSING_NAMED).join(", ")}`
      : "",
    ranDsymutil ? "dsymutil linked the debug map" : "",
  ]
    .filter(Boolean)
    .join("; ");

const reportSymbols = (
  ips: Ips,
  lookup: Map<string, Resolved>,
  missing: ReadonlyArray<string>,
  ranDsymutil: boolean,
): ReportSymbols => ({ lookup, status: statusOf(ips, lookup), note: noteOf(missing, ranDsymutil) });

export const symbolicate = Effect.fn("symbolicate")(function* (
  reports: ReadonlyArray<Ips>,
  options: SymbolicateOptions,
) {
  const started = yield* Clock.currentTimeMillis;
  const wanted = reports.flatMap(wantedImagesOf);
  const lookups = reports.map(() => new Map<string, Resolved>());
  const missing = reports.map((): Array<string> => []);
  if (wanted.length === 0) {
    const none: Symbolicated = {
      reports: reports.map((ips, index) => reportSymbols(ips, lookups[index]!, [], false)),
      ms: 0,
      dsymutil: false,
    };
    return none;
  }

  const names = new Set(wanted.map((entry) => entry.image.name ?? ""));
  const found = yield* findCandidates(options.products, names);
  const homeDir = (yield* home) ?? "";
  const binaries = [...found.binaries, ...installedCopies(wanted, homeDir)];
  const byUuid = yield* debugFilesByUuid(found.dsyms, binaries);

  let ranDsymutil = false;
  for (const entry of wanted) {
    const uuid = entry.image.uuid!.toLowerCase();
    const files = byUuid.get(uuid);
    if (!files) {
      missing[entry.report]!.push(entry.image.name ?? uuid);
      continue;
    }
    const result = yield* symbolicateImage(entry, files, options.tmp);
    if (result.ranDsymutil) ranDsymutil = true;
    result.resolved.forEach((resolved, index) => {
      if (resolved) lookups[entry.report]!.set(`${entry.index}:${entry.offsets[index]!}`, resolved);
    });
  }
  const finished = yield* Clock.currentTimeMillis;
  const symbolicated: Symbolicated = {
    reports: reports.map((ips, index) =>
      reportSymbols(ips, lookups[index]!, [...new Set(missing[index])], ranDsymutil),
    ),
    ms: Math.round(finished - started),
    dsymutil: ranDsymutil,
  };
  return symbolicated;
});
