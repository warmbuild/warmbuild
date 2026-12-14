import type { CiReport } from "../ci-report/ci-report.ts";
import type { Finding } from "./findings.ts";
import { compileParallelism, mb, median, plural, seconds, sum } from "../report-figures.ts";

const MIN_ASSET_SOLE_MS = 30_000;
const MIN_VECTOR_SAVE_MS = 5_000;
const LARGE_CAR_BYTES = 20e6;
const MAX_HEAVY_CATALOGS = 5;

interface AssetFigures {
  readonly latest: CiReport;
  readonly images: number;
  readonly vector: number;
  readonly soleMs: number;
  readonly taskMs: number;
  readonly carBytes: number;
}

const medianAssetTime = (reports: ReadonlyArray<CiReport>, field: "soleMs" | "taskMs") =>
  median(
    reports.map((report) =>
      sum(report.builds.map((build) => build.categories.assets?.[field] ?? 0)),
    ),
  );

const assetFigures = (reports: ReadonlyArray<CiReport>): AssetFigures => {
  const latest = reports.find((report) => report.catalogs.length > 0) ?? reports[0]!;
  return {
    latest,
    images: sum(latest.catalogs.map((catalog) => catalog.images)),
    vector: sum(latest.catalogs.map((catalog) => catalog.vectorPreserved)),
    soleMs: medianAssetTime(reports, "soleMs"),
    taskMs: medianAssetTime(reports, "taskMs"),
    carBytes: Math.max(0, ...latest.cars.map((car) => car.bytes)),
  };
};

const vectorSaveMs = ({ vector, images, soleMs }: AssetFigures) =>
  vector > 0 && images > 0 ? soleMs * (vector / images) : null;

const assetsWorthFixing = (figures: AssetFigures, saveMs: number | null) => {
  if (figures.carBytes >= LARGE_CAR_BYTES) return true;
  if (figures.vector === 0) return figures.soleMs >= MIN_ASSET_SOLE_MS;
  return (saveMs ?? 0) >= MIN_VECTOR_SAVE_MS;
};

const assetsDetail = ({ vector, images, soleMs, taskMs, carBytes }: AssetFigures) => {
  const vectors =
    vector > 0
      ? ` ${vector} of ${images} images are SVG or PDF with Preserve Vector Data, which actool renders at every size and scale.`
      : "";
  const car = carBytes > 0 ? ` The largest Assets.car is ${mb(carBytes)}.` : "";
  return `Asset catalog tasks take ${seconds(taskMs)} of task time per build; for ${seconds(soleMs)} nothing else runs.${vectors}${car}`;
};

const heaviestCatalogs = (latest: CiReport) =>
  [...latest.catalogs]
    .sort((a, b) => b.vectorPreserved - a.vectorPreserved || b.bytes - a.bytes)
    .slice(0, MAX_HEAVY_CATALOGS)
    .map((catalog) => ({
      name: catalog.path,
      value: `${catalog.images} images, ${catalog.vectorPreserved} vector-preserved, ${mb(catalog.bytes)}`,
    }));

export const assets = (reports: ReadonlyArray<CiReport>): Array<Finding> => {
  const figures = assetFigures(reports);
  const saveMs = vectorSaveMs(figures);
  if (!assetsWorthFixing(figures, saveMs)) return [];
  const hasVectors = figures.vector > 0;
  return [
    {
      kind: "assets",
      title: hasVectors
        ? `${plural(figures.vector, "vector image")} with Preserve Vector Data slow the asset catalogs`
        : "Asset catalogs hold up the build",
      detail: assetsDetail(figures),
      fix: hasVectors
        ? "Turn off Preserve Vector Data where the image is only shown at one size, or ship those images as PNG (or text, e.g. emoji flags). The saving assumes asset time scales with the share of vector images."
        : "Move rarely changing images into a separate catalog or a resource bundle so they are not recompiled with every change.",
      saveMs: saveMs === null ? null : Math.round(saveMs),
      items: heaviestCatalogs(figures.latest),
    },
  ];
};

export const slowModules = (reports: ReadonlyArray<CiReport>): Array<Finding> => {
  const per = new Map<string, Array<number>>();
  for (const r of reports) {
    const factor = compileParallelism(r);
    const totals = new Map<string, number>();
    for (const b of r.builds)
      for (const t of b.targets)
        totals.set(t.name, (totals.get(t.name) ?? 0) + t.compileMs * factor);
    for (const [name, ms] of totals) per.set(name, [...(per.get(name) ?? []), ms]);
  }
  const top = [...per]
    .map(([name, xs]) => ({ name, ms: median(xs) }))
    .filter((t) => t.ms >= 60_000)
    .sort((a, b) => b.ms - a.ms)
    .slice(0, 5);
  if (top.length === 0) return [];
  return [
    {
      kind: "slow-module",
      title: `${top[0]!.name} is the slowest module to compile`,
      detail: `Compiling it takes about ${seconds(top[0]!.ms)} of the build when it misses the cache (its task time, scaled by how parallel the build's compilation is).`,
      fix: "Split the module so its parts compile in parallel and a change recompiles less; or keep it out of the change path so it comes from the cache. The saving assumes a split in two halves its compile time.",
      saveMs: Math.round(top[0]!.ms / 2),
      items: top.map((t) => ({ name: t.name, value: seconds(t.ms) })),
    },
  ];
};
