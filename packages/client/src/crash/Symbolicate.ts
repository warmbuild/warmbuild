import { readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { SymbolicationStatus } from "@warmbuild/api/Crashes";
import { crashingFrames, frameKey, isOwnImage, type Ips, type IpsImage, type Resolved } from "./Ips.ts";
import { machOUuids } from "./MachO.ts";

// Names the job's own frames with file and line on the runner, so nothing but text leaves it. atos
// reads a dSYM when the build made one (DEBUG_INFORMATION_FORMAT = dwarf-with-dsym, Release) or the
// binary's debug map, which points at the object files still in DerivedData (Debug, dwarf). When atos
// finds no lines in a binary, dsymutil links its debug map into a dSYM first; only for images that
// crashed, only after a crash.

export type Run = (args: ReadonlyArray<string>) => string | undefined;

export interface SymbolicateOptions {
  // Build/Products directories of the job's DerivedData.
  readonly products: ReadonlyArray<string>;
  // Where dsymutil may write.
  readonly tmp: string;
  readonly xcrun: Run;
  readonly now?: () => number;
}

export interface Symbolicated {
  // Per report, in the order given: what atos found, keyed by frameKey, and how complete it is.
  readonly reports: ReadonlyArray<{ readonly lookup: Map<string, Resolved>; readonly status: SymbolicationStatus; readonly note: string }>;
  readonly ms: number;
  readonly dsymutil: boolean;
}

const MAX_FILES = 20_000;
const SKIP = new Set(["Headers", "Modules", "_CodeSignature", "Resources", "PrivateHeaders"]);

// Files named after one of `names`, and DWARF files of dSYMs, below the products.
export const findCandidates = (roots: ReadonlyArray<string>, names: ReadonlySet<string>) => {
  const binaries: Array<string> = [];
  const dsyms: Array<string> = [];
  let seen = 0;
  const walk = (dir: string, depth: number, inDsym: boolean) => {
    if (depth > 8 || seen > MAX_FILES) return;
    let entries: Array<string>;
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const e of entries) {
      seen++;
      const p = join(dir, e);
      if (e.endsWith(".dSYM")) {
        walk(join(p, "Contents/Resources/DWARF"), depth + 1, true);
        continue;
      }
      let st;
      try {
        st = statSync(p);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (!SKIP.has(e)) walk(p, depth + 1, inDsym);
      } else if (inDsym) dsyms.push(p);
      else if (names.has(e)) binaries.push(p);
    }
  };
  for (const r of roots) walk(r, 0, false);
  return { binaries, dsyms };
};

const parseAtos = (line: string): Resolved | undefined => {
  const t = line.trim();
  if (!t || /^0x[0-9a-f]+$/i.test(t)) return undefined;
  const withLine = /^(.*) \(in (.+?)\) \(([^()]+):(\d+)\)$/.exec(t);
  if (withLine) return { symbol: withLine[1]!, file: withLine[3]!.split("/").pop()!, line: Number(withLine[4]) };
  const named = /^(.*) \(in (.+?)\)(?: \+ \d+)?$/.exec(t);
  if (named && !/^0x[0-9a-f]+$/i.test(named[1]!)) return { symbol: named[1]!, file: null, line: null };
  return undefined;
};

const hex = (n: number) => `0x${n.toString(16)}`;

// One atos call per image: every address of the report in that image, in order.
const atos = (run: Run, file: string, image: IpsImage, offsets: ReadonlyArray<number>): Array<Resolved | undefined> | undefined => {
  const base = image.base ?? 0;
  const out = run(["atos", "-o", file, "-arch", image.arch ?? "arm64", "-l", hex(base), ...offsets.map((o) => hex(base + o))]);
  if (out === undefined) return undefined;
  const lines = out.split("\n");
  return offsets.map((_, i) => parseAtos(lines[i] ?? ""));
};

export const symbolicate = (ips: ReadonlyArray<Ips>, o: SymbolicateOptions): Symbolicated => {
  const now = o.now ?? Date.now;
  const started = now();
  const lookups = new Map<string, Resolved>();
  // The job's own images that frames point into, per report.
  const wanted = ips.flatMap((r, ri) => {
    const images = r.body.usedImages ?? [];
    const offsets = new Map<number, Set<number>>();
    const frames = [...(r.body.lastExceptionBacktrace ?? []), ...(r.body.threads ?? []).flatMap((t) => t.frames ?? [])];
    for (const f of frames) {
      const image = images[f.imageIndex ?? -1];
      if (!image?.uuid || !isOwnImage(image)) continue;
      const s = offsets.get(f.imageIndex!) ?? new Set();
      s.add(f.imageOffset ?? 0);
      offsets.set(f.imageIndex!, s);
    }
    return [...offsets].map(([index, set]) => ({ ri, index, image: images[index]!, offsets: [...set] }));
  });
  if (wanted.length === 0) return { reports: perReport(ips, lookups, new Map()), ms: 0, dsymutil: false };

  const names = new Set(wanted.map((w) => w.image.name ?? ""));
  const found = findCandidates(o.products, names);
  // The installed copy in the Simulator (the report anonymizes the home directory) has the same debug map.
  const installed = wanted.map((w) => (w.image.path ?? "").replace(/^\/Users\/USER\//, `${homedir()}/`)).filter((p) => p.startsWith("/"));
  const byUuid = new Map<string, { dsym?: string; binary?: string }>();
  for (const f of found.dsyms) for (const s of machOUuids(f)) byUuid.set(s.uuid, { ...byUuid.get(s.uuid), dsym: f });
  for (const f of [...found.binaries, ...installed]) {
    for (const s of machOUuids(f)) {
      const e = byUuid.get(s.uuid) ?? {};
      if (!e.binary) byUuid.set(s.uuid, { ...e, binary: f });
    }
  }

  let ranDsymutil = false;
  // Per report: images with no binary or dSYM in the products.
  const missing = new Map<number, Set<string>>();
  for (const w of wanted) {
    const uuid = w.image.uuid!.toLowerCase();
    const files = byUuid.get(uuid);
    const keyOf = (offset: number) => `${w.ri}|${w.index}:${offset}`;
    const apply = (rs: Array<Resolved | undefined>) => rs.forEach((r, i) => r && lookups.set(keyOf(w.offsets[i]!), r));
    const complete = (rs: Array<Resolved | undefined> | undefined) => !!rs && rs.every((r) => r?.file);
    if (!files) {
      missing.set(w.ri, (missing.get(w.ri) ?? new Set()).add(w.image.name ?? uuid));
      continue;
    }
    if (files.dsym) {
      const rs = atos(o.xcrun, files.dsym, w.image, w.offsets);
      if (rs) apply(rs);
      if (complete(rs) || !files.binary) continue;
    }
    if (files.binary) {
      const rs = atos(o.xcrun, files.binary, w.image, w.offsets);
      if (rs) apply(rs);
      if (complete(rs) || files.dsym) continue;
      // No lines from the debug map: link it into a dSYM and ask again.
      const out = join(o.tmp, `${uuid}.dSYM`);
      if (o.xcrun(["dsymutil", files.binary, "--arch", w.image.arch ?? "arm64", "-o", out]) !== undefined) {
        ranDsymutil = true;
        const dwarf = join(out, "Contents/Resources/DWARF", files.binary.split("/").pop()!);
        const again = atos(o.xcrun, dwarf, w.image, w.offsets);
        if (again) apply(again);
      }
    }
  }
  return { reports: perReport(ips, lookups, missing, ranDsymutil), ms: Math.round(now() - started), dsymutil: ranDsymutil };
};

// Keys are `${report}|${frameKey}` while looking up; each report gets its own map.
const perReport = (ips: ReadonlyArray<Ips>, all: ReadonlyMap<string, Resolved>, missing: ReadonlyMap<number, ReadonlySet<string>>, ranDsymutil = false) =>
  ips.map((r, ri) => {
    const absent = [...(missing.get(ri) ?? [])];
    const note = [absent.length ? `no binary or dSYM in DerivedData for ${absent.slice(0, 3).join(", ")}` : "", ranDsymutil ? "dsymutil linked the debug map" : ""]
      .filter(Boolean)
      .join("; ");
    const lookup = new Map<string, Resolved>();
    const prefix = `${ri}|`;
    for (const [k, v] of all) if (k.startsWith(prefix)) lookup.set(k.slice(prefix.length), v);
    return { lookup, status: statusOf(r, lookup), note };
  });

// Over the report's crashing frames in the job's own images.
const statusOf = (r: Ips, lookup: ReadonlyMap<string, Resolved>): SymbolicationStatus => {
  let own = 0;
  let lines = 0;
  let named = 0;
  const images = r.body.usedImages ?? [];
  for (const f of crashingFrames(r.body)) {
    const image = images[f.imageIndex ?? -1];
    if (!image || !isOwnImage(image)) continue;
    own++;
    const found = lookup.get(frameKey(f));
    if (found?.file || f.sourceLine) lines++;
    else if (found?.symbol || f.symbol) named++;
  }
  if (own === 0) return "none";
  if (lines === own) return "full";
  if (lines > 0) return "partial";
  return named > 0 ? "names" : "none";
};
