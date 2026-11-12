import { Schema } from "effect";

// What a job ran on that the caches depend on, and when it changed.
// - Xcode: every compile cache key includes the compiler, so a new Xcode build fills the cache again.
// - The runner image: with the same Xcode, compile keys stay the same; only what else came with it
//   (tools, the Simulator runtimes) changes.
// - The Simulator runtime the tests ran on: cached test results are keyed by its build.
// A change is a value no job among the previous ones had: images roll out to runners over days, so a
// repository's jobs switch back and forth between two images, and only the first job on the new one
// fills the cache.

const Name = Schema.String.check(Schema.isMaxLength(300));

export const JobEnvironment = Schema.Struct({
  // ImageVersion on GitHub-hosted runners (e.g. 20261104.0337.1), null on self-hosted ones.
  image: Schema.NullOr(Name),
  // ImageOS (e.g. macos15), for display.
  imageOs: Schema.NullOr(Name),
  // The runtimes the tests ran on, from the result bundles, e.g. "iOS Simulator 27.2 (24C55)".
  runtimes: Schema.Array(Name).check(Schema.isMaxLength(10)),
});
export type JobEnvironment = typeof JobEnvironment.Type;

export const EnvironmentFacts = Schema.Struct({
  image: Schema.NullOr(Name),
  imageOs: Schema.NullOr(Name),
  xcode: Schema.NullOr(Name),
  // Null when the job ran no tests or its report predates `environment`.
  runtimes: Schema.NullOr(Schema.Array(Name)),
});
export type EnvironmentFacts = typeof EnvironmentFacts.Type;

export const EnvironmentChange = Schema.Struct({
  what: Schema.Literals(["xcode", "image", "runtime"]),
  from: Name,
  to: Name,
});
export type EnvironmentChange = typeof EnvironmentChange.Type;

// What the previous jobs ran on: every value seen, and the newest of each.
export const EnvironmentSeen = Schema.Struct({
  jobs: Schema.Int,
  images: Schema.Array(Name),
  xcodes: Schema.Array(Name),
  runtimes: Schema.Array(Name),
  latest: EnvironmentFacts,
});
export type EnvironmentSeen = typeof EnvironmentSeen.Type;

export const EnvironmentShift = Schema.Struct({
  jobId: Schema.Int,
  createdAt: Schema.Number,
  ref: Name,
  changes: Schema.Array(EnvironmentChange),
  // Compile cache hit rate of the job that changed, the median of the five before, and how many
  // jobs it took to come back within 10 points of it (null: not yet).
  hitRate: Schema.NullOr(Schema.Number),
  before: Schema.NullOr(Schema.Number),
  recoveredAfter: Schema.NullOr(Schema.Int),
});
export type EnvironmentShift = typeof EnvironmentShift.Type;

export const EnvironmentView = Schema.Struct({
  current: EnvironmentFacts,
  // What the newest jobs ran on, for a job about to be stored to compare itself with.
  seen: EnvironmentSeen,
  // Median compile cache hit rate of the five newest jobs.
  recentHitRate: Schema.NullOr(Schema.Number),
  // Newest first.
  shifts: Schema.Array(EnvironmentShift).check(Schema.isMaxLength(20)),
});
export type EnvironmentView = typeof EnvironmentView.Type;

export const WINDOW = 20;

interface ReportLike {
  readonly job: { readonly runner: string; readonly xcode: string; readonly ref: string };
  readonly environment?: JobEnvironment | null | undefined;
  readonly builds: ReadonlyArray<{ readonly cacheHits: number; readonly cacheMisses: number }>;
}

// Reports from before `environment` have the image version only at the end of `job.runner`.
export const environmentOf = (r: ReportLike): EnvironmentFacts => ({
  image: r.environment ? r.environment.image : (/(?:^|\s)(\d{8}\.\d+(?:\.\d+)*)$/.exec(r.job.runner)?.[1] ?? null),
  imageOs: r.environment?.imageOs ?? null,
  xcode: r.job.xcode.trim() || null,
  runtimes: r.environment && r.environment.runtimes.length > 0 ? r.environment.runtimes : null,
});

// "Xcode 27.2 Build version 27B52" → "Xcode 27.2 (27B52)".
export const xcodeLabel = (xcode: string) => xcode.replace(/^(Xcode [\d.]+) Build version (\S+)$/, "$1 ($2)");
export const imageLabel = (image: string, os: string | null) => (os ? `${os} ${image}` : image);

// "iOS Simulator 27.2 (24C55)" → "iOS Simulator".
const platformOf = (runtime: string) => runtime.replace(/\s*\d.*$/, "");

export const seenOf = (previous: ReadonlyArray<EnvironmentFacts>): EnvironmentSeen => {
  const latest: EnvironmentFacts = {
    image: previous.find((e) => e.image)?.image ?? null,
    imageOs: previous.find((e) => e.image)?.imageOs ?? null,
    xcode: previous.find((e) => e.xcode)?.xcode ?? null,
    runtimes: previous.find((e) => e.runtimes)?.runtimes ?? null,
  };
  const uniq = (xs: ReadonlyArray<string | null>) => [...new Set(xs.filter((x): x is string => !!x))].slice(0, 50);
  return {
    jobs: previous.length,
    images: uniq(previous.map((e) => e.image)),
    xcodes: uniq(previous.map((e) => e.xcode)),
    runtimes: uniq(previous.flatMap((e) => e.runtimes ?? [])),
    latest,
  };
};

// What changed for a job against the jobs before it; nothing when there were none.
export const environmentChanges = (seen: EnvironmentSeen, current: EnvironmentFacts): Array<EnvironmentChange> => {
  if (seen.jobs === 0) return [];
  const out: Array<EnvironmentChange> = [];
  if (current.xcode && seen.xcodes.length && !seen.xcodes.includes(current.xcode)) out.push({ what: "xcode", from: xcodeLabel(seen.latest.xcode ?? seen.xcodes[0]!), to: xcodeLabel(current.xcode) });
  if (current.image && seen.images.length && !seen.images.includes(current.image))
    out.push({ what: "image", from: imageLabel(seen.latest.image ?? seen.images[0]!, seen.latest.imageOs), to: imageLabel(current.image, current.imageOs) });
  if (current.runtimes && seen.runtimes.length)
    for (const r of current.runtimes.filter((x) => !seen.runtimes.includes(x))) {
      const before = (seen.latest.runtimes ?? seen.runtimes).find((x) => platformOf(x) === platformOf(r));
      out.push({ what: "runtime", from: before ?? "none", to: r });
    }
  return out;
};

export const hitRateOf = (r: ReportLike): number | null => {
  const hits = r.builds.reduce((a, b) => a + b.cacheHits, 0);
  const misses = r.builds.reduce((a, b) => a + b.cacheMisses, 0);
  return hits + misses > 0 ? hits / (hits + misses) : null;
};

const median = (xs: ReadonlyArray<number>) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

// From a repository's recent reports, newest first.
export const environmentView = (rows: ReadonlyArray<{ readonly id: number; readonly createdAt: number; readonly report: ReportLike }>): EnvironmentView | null => {
  if (rows.length === 0) return null;
  const facts = rows.map((r) => environmentOf(r.report));
  const rates = rows.map((r) => hitRateOf(r.report));
  const shifts: Array<EnvironmentShift> = [];
  for (let i = rows.length - 2; i >= 0; i--) {
    const changes = environmentChanges(seenOf(facts.slice(i + 1, i + 1 + WINDOW)), facts[i]!);
    if (changes.length === 0) continue;
    const before = rates.slice(i + 1, i + 6).filter((x): x is number => x !== null);
    const base = before.length ? median(before) : null;
    let recoveredAfter: number | null = null;
    if (base !== null)
      for (let j = i; j >= 0; j--)
        if (rates[j] !== null && rates[j]! >= base - 0.1) {
          recoveredAfter = i - j;
          break;
        }
    shifts.push({ jobId: rows[i]!.id, createdAt: rows[i]!.createdAt, ref: rows[i]!.report.job.ref, changes, hitRate: rates[i] ?? null, before: base, recoveredAfter });
  }
  const recent = rates.slice(0, 5).filter((x): x is number => x !== null);
  return { current: facts[0]!, seen: seenOf(facts.slice(0, WINDOW)), recentHitRate: recent.length ? median(recent) : null, shifts: shifts.reverse().slice(0, 20) };
};

// One sentence per kind of change, for the job summary and the dashboard. `hitRate`: this job's.
export const changeText = (changes: ReadonlyArray<EnvironmentChange>, o: { readonly xcode: string | null; readonly hitRate: number | null; readonly before: number | null; readonly testCache: boolean }): string => {
  const { hitRate, before } = o;
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  const parts: Array<string> = [];
  const xcode = changes.find((c) => c.what === "xcode");
  const image = changes.find((c) => c.what === "image");
  const runtimes = changes.filter((c) => c.what === "runtime");
  const rate = hitRate !== null ? ` The compilation cache hit ${pct(hitRate)} in this job${before !== null ? ` (${pct(before)} before)` : ""}.` : "";
  if (xcode) {
    parts.push(
      `${image ? `The runner image changed (${image.from} → ${image.to}) and with it Xcode` : "Xcode changed"} (${xcode.from} → ${xcode.to}). Every compilation cache key includes the compiler, so this run fills the cache again: expect a slow build this time; the next runs reuse what it stores.${rate}`,
    );
  } else if (image) {
    const fell = hitRate !== null && before !== null && hitRate < before - 0.1;
    parts.push(
      `The runner image changed (${image.from} → ${image.to}). Xcode is the same${o.xcode ? ` (${xcodeLabel(o.xcode)})` : ""}, so compiled results still apply${fell ? `, yet the hit rate fell to ${pct(hitRate)} (${pct(before)} before): something else that keys the cache came with the image` : ""}.${fell ? "" : rate}`,
    );
  }
  for (const r of runtimes)
    parts.push(
      `The tests ran on a new Simulator runtime (${r.from === "none" ? r.to : `${r.from} → ${r.to}`}).${o.testCache ? " Cached test results are keyed by the runtime, so every test target runs in full this time." : " Test times may shift with it."}`,
    );
  return parts.join(" ");
};
