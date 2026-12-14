import type { SymbolicationStatus } from "@warmbuild/api/ci-report/crashes";
import { Clock, Effect } from "effect";
import { home } from "@warmbuild/core/environment-variables";
import { symbolicateImage, type WantedImage } from "./atos.ts";
import { debugFilesByUuid, findCandidates } from "./debug-files.ts";
import { crashingFrames, frameKey, isOwnImage, type Ips, type Resolved } from "./ips.ts";
import type { IpsFrame } from "./ips-schema.ts";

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

type FrameDetail = "line" | "name" | "address";

const ownCrashingFrames = (ips: Ips) => {
  const images = ips.body.usedImages ?? [];
  return crashingFrames(ips.body).filter((frame) => {
    const image = images[frame.imageIndex ?? -1];
    return image !== undefined && isOwnImage(image);
  });
};

const detailOf = (frame: IpsFrame, found: Resolved | undefined): FrameDetail => {
  if (found?.file || frame.sourceLine) return "line";
  if (found?.symbol || frame.symbol) return "name";
  return "address";
};

const statusOf = (ips: Ips, lookup: ReadonlyMap<string, Resolved>): SymbolicationStatus => {
  const details = ownCrashingFrames(ips).map((frame) =>
    detailOf(frame, lookup.get(frameKey(frame))),
  );
  const lines = details.filter((detail) => detail === "line").length;
  if (details.length === 0) return "none";
  if (lines === details.length) return "full";
  if (lines > 0) return "partial";
  return details.includes("name") ? "names" : "none";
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
  const configuredHome = yield* home;
  const homeDir = configuredHome ?? "";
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
