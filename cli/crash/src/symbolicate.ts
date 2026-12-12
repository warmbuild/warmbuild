import type { SymbolicationStatus } from "@warmbuild/api/ci-report/crashes";
import { Clock, Effect } from "effect";
import { home } from "@warmbuild/core/environment-variables";
import { symbolicateImage, type WantedImage } from "./atos.ts";
import { debugFilesByUuid, findCandidates } from "./debug-files.ts";
import { crashingFrames, frameKey, isOwnImage, type Ips, type Resolved } from "./ips.ts";

export interface SymbolicateOptions {
  readonly products: ReadonlyArray<string>;
  readonly tmp: string;
}

export interface ReportSymbols {
  readonly lookup: Map<string, Resolved>;
  readonly status: SymbolicationStatus;
  readonly note: string;
}

export interface Symbolicated {
  readonly reports: ReadonlyArray<ReportSymbols>;
  readonly ms: number;
  readonly dsymutil: boolean;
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

// The Simulator's installed copy has the same debug map; reports write home as /Users/USER.
const installedCopies = (wanted: ReadonlyArray<WantedImage>, homeDir: string) =>
  wanted
    .map((entry) => (entry.image.path ?? "").replace(/^\/Users\/USER\//, `${homeDir}/`))
    .filter((path) => path.startsWith("/"));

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
