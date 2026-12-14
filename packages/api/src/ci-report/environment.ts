import { Schema } from "effect";

const Name = Schema.String.check(Schema.isMaxLength(300));

export const JobEnvironment = Schema.Struct({
  image: Schema.NullOr(Name),
  imageOs: Schema.NullOr(Name),
  runtimes: Schema.Array(Name).check(Schema.isMaxLength(10)),
});
export type JobEnvironment = typeof JobEnvironment.Type;

export const EnvironmentFacts = Schema.Struct({
  image: Schema.NullOr(Name),
  imageOs: Schema.NullOr(Name),
  xcode: Schema.NullOr(Name),
  runtimes: Schema.NullOr(Schema.Array(Name)),
});
export type EnvironmentFacts = typeof EnvironmentFacts.Type;

export const EnvironmentChange = Schema.Struct({
  what: Schema.Literals(["xcode", "image", "runtime"]),
  from: Name,
  to: Name,
});
export type EnvironmentChange = typeof EnvironmentChange.Type;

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
  hitRate: Schema.NullOr(Schema.Number),
  before: Schema.NullOr(Schema.Number),
  recoveredAfter: Schema.NullOr(Schema.Int),
});
export type EnvironmentShift = typeof EnvironmentShift.Type;

export const EnvironmentView = Schema.Struct({
  current: EnvironmentFacts,
  seen: EnvironmentSeen,
  recentHitRate: Schema.NullOr(Schema.Number),
  shifts: Schema.Array(EnvironmentShift).check(Schema.isMaxLength(20)),
});
export type EnvironmentView = typeof EnvironmentView.Type;

export const WINDOW = 20;

interface ReportLike {
  readonly job: { readonly runner: string; readonly xcode: string; readonly ref: string };
  readonly environment?: JobEnvironment | null | undefined;
  readonly builds: ReadonlyArray<{ readonly cacheHits: number; readonly cacheMisses: number }>;
}

const MAX_SEEN = 50;
const MAX_SHIFTS = 20;
const BASELINE_JOBS = 5;
// Hit rates within ten points of each other count as the same: one job's rate is noisy.
const HIT_RATE_MARGIN = 0.1;

export const environmentOf = (report: ReportLike): EnvironmentFacts => ({
  image: report.environment
    ? report.environment.image
    : (/(?:^|\s)(\d{8}\.\d+(?:\.\d+)*)$/.exec(report.job.runner)?.[1] ?? null),
  imageOs: report.environment?.imageOs ?? null,
  xcode: report.job.xcode.trim() || null,
  runtimes:
    report.environment && report.environment.runtimes.length > 0
      ? report.environment.runtimes
      : null,
});

export const xcodeLabel = (xcode: string) =>
  xcode.replace(/^(Xcode [\d.]+) Build version (\S+)$/, "$1 ($2)");
export const imageLabel = (image: string, os: string | null) => (os ? `${os} ${image}` : image);

const platformOf = (runtime: string) => runtime.replace(/\s*\d.*$/, "");

const distinctNames = (names: ReadonlyArray<string | null>) =>
  [...new Set(names.filter((name): name is string => !!name))].slice(0, MAX_SEEN);

export const seenOf = (previous: ReadonlyArray<EnvironmentFacts>): EnvironmentSeen => {
  const withImage = previous.find((facts) => facts.image);
  const latest: EnvironmentFacts = {
    image: withImage?.image ?? null,
    imageOs: withImage?.imageOs ?? null,
    xcode: previous.find((facts) => facts.xcode)?.xcode ?? null,
    runtimes: previous.find((facts) => facts.runtimes)?.runtimes ?? null,
  };
  return {
    jobs: previous.length,
    images: distinctNames(previous.map((facts) => facts.image)),
    xcodes: distinctNames(previous.map((facts) => facts.xcode)),
    runtimes: distinctNames(previous.flatMap((facts) => facts.runtimes ?? [])),
    latest,
  };
};

const xcodeChange = (seen: EnvironmentSeen, current: EnvironmentFacts) => {
  const { xcode } = current;
  if (!xcode || !seen.xcodes.length || seen.xcodes.includes(xcode)) return [];
  const from = xcodeLabel(seen.latest.xcode ?? seen.xcodes[0]!);
  return [{ what: "xcode" as const, from, to: xcodeLabel(xcode) }];
};

const imageChange = (seen: EnvironmentSeen, current: EnvironmentFacts) => {
  const { image } = current;
  if (!image || !seen.images.length || seen.images.includes(image)) return [];
  const from = imageLabel(seen.latest.image ?? seen.images[0]!, seen.latest.imageOs);
  return [{ what: "image" as const, from, to: imageLabel(image, current.imageOs) }];
};

const runtimeChanges = (seen: EnvironmentSeen, current: EnvironmentFacts) => {
  if (!current.runtimes || !seen.runtimes.length) return [];
  const previous = seen.latest.runtimes ?? seen.runtimes;
  const added = current.runtimes.filter((runtime) => !seen.runtimes.includes(runtime));
  return added.map((runtime) => {
    const before = previous.find((earlier) => platformOf(earlier) === platformOf(runtime));
    return { what: "runtime" as const, from: before ?? "none", to: runtime };
  });
};

export const environmentChanges = (
  seen: EnvironmentSeen,
  current: EnvironmentFacts,
): Array<EnvironmentChange> => {
  if (seen.jobs === 0) return [];
  return [
    ...xcodeChange(seen, current),
    ...imageChange(seen, current),
    ...runtimeChanges(seen, current),
  ];
};

export const hitRateOf = (report: ReportLike): number | null => {
  const hits = report.builds.reduce((sum, build) => sum + build.cacheHits, 0);
  const misses = report.builds.reduce((sum, build) => sum + build.cacheMisses, 0);
  return hits + misses > 0 ? hits / (hits + misses) : null;
};

const median = (values: ReadonlyArray<number>) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

const medianRate = (rates: ReadonlyArray<number | null>) => {
  const known = rates.filter((rate): rate is number => rate !== null);
  return known.length ? median(known) : null;
};

type HitRates = ReadonlyArray<number | null>;

const jobsUntilRecovered = (rates: HitRates, index: number, base: number | null) => {
  if (base === null) return null;
  for (let later = index; later >= 0; later--) {
    const rate = rates[later];
    const recovered = rate !== null && rate! >= base - HIT_RATE_MARGIN;
    if (recovered) return index - later;
  }
  return null;
};

interface EnvironmentRow {
  readonly id: number;
  readonly createdAt: number;
  readonly report: ReportLike;
}

const shiftAt = (
  rows: ReadonlyArray<EnvironmentRow>,
  facts: ReadonlyArray<EnvironmentFacts>,
  rates: HitRates,
  index: number,
): EnvironmentShift | null => {
  const seen = seenOf(facts.slice(index + 1, index + 1 + WINDOW));
  const changes = environmentChanges(seen, facts[index]!);
  if (changes.length === 0) return null;
  const before = medianRate(rates.slice(index + 1, index + 1 + BASELINE_JOBS));
  const row = rows[index]!;
  return {
    jobId: row.id,
    createdAt: row.createdAt,
    ref: row.report.job.ref,
    changes,
    hitRate: rates[index] ?? null,
    before,
    recoveredAfter: jobsUntilRecovered(rates, index, before),
  };
};

export const environmentView = (rows: ReadonlyArray<EnvironmentRow>): EnvironmentView | null => {
  if (rows.length === 0) return null;
  const facts = rows.map((row) => environmentOf(row.report));
  const rates = rows.map((row) => hitRateOf(row.report));
  const shifts: Array<EnvironmentShift> = [];
  for (let index = rows.length - 2; index >= 0; index--) {
    const shift = shiftAt(rows, facts, rates, index);
    if (shift) shifts.push(shift);
  }
  return {
    current: facts[0]!,
    seen: seenOf(facts.slice(0, WINDOW)),
    recentHitRate: medianRate(rates.slice(0, BASELINE_JOBS)),
    shifts: shifts.reverse().slice(0, MAX_SHIFTS),
  };
};

const percent = (share: number) => `${Math.round(share * 100)}%`;

interface ChangeJob {
  readonly xcode: string | null;
  readonly hitRate: number | null;
  readonly before: number | null;
  readonly testCache: boolean;
}

const rateText = ({ hitRate, before }: ChangeJob) => {
  if (hitRate === null) return "";
  const earlier = before !== null ? ` (${percent(before)} before)` : "";
  return ` The compilation cache hit ${percent(hitRate)} in this job${earlier}.`;
};

const xcodeText = (
  xcode: EnvironmentChange,
  image: EnvironmentChange | undefined,
  job: ChangeJob,
) => {
  const what = image
    ? `The runner image changed (${image.from} → ${image.to}) and with it Xcode`
    : "Xcode changed";
  return `${what} (${xcode.from} → ${xcode.to}). Every compilation cache key includes the compiler, so this run fills the cache again: expect a slow build this time; the next runs reuse what it stores.${rateText(job)}`;
};

const imageText = (image: EnvironmentChange, job: ChangeJob) => {
  const { hitRate, before } = job;
  const sameXcode = job.xcode ? ` (${xcodeLabel(job.xcode)})` : "";
  const fell = hitRate !== null && before !== null && hitRate < before - HIT_RATE_MARGIN;
  const fallText = fell
    ? `, yet the hit rate fell to ${percent(hitRate)} (${percent(before)} before): something else that keys the cache came with the image`
    : "";
  const tail = fell ? "" : rateText(job);
  return `The runner image changed (${image.from} → ${image.to}). Xcode is the same${sameXcode}, so compiled results still apply${fallText}.${tail}`;
};

const runtimeText = (runtime: EnvironmentChange, job: ChangeJob) => {
  const change = runtime.from === "none" ? runtime.to : `${runtime.from} → ${runtime.to}`;
  const effect = job.testCache
    ? " Cached test results are keyed by the runtime, so every test target runs in full this time."
    : " Test times may shift with it.";
  return `The tests ran on a new Simulator runtime (${change}).${effect}`;
};

const toolchainText = (changes: ReadonlyArray<EnvironmentChange>, job: ChangeJob) => {
  const xcode = changes.find((change) => change.what === "xcode");
  const image = changes.find((change) => change.what === "image");
  if (xcode) return [xcodeText(xcode, image, job)];
  if (image) return [imageText(image, job)];
  return [];
};

export const changeText = (changes: ReadonlyArray<EnvironmentChange>, job: ChangeJob): string => {
  const runtimes = changes.filter((change) => change.what === "runtime");
  const parts = [
    ...toolchainText(changes, job),
    ...runtimes.map((runtime) => runtimeText(runtime, job)),
  ];
  return parts.join(" ");
};
