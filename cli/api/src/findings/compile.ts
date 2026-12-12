import type { CiReport } from "../ci-report/ci-report.ts";
import type { Finding } from "./findings.ts";
import { compileParallelism, mb, median, plural, seconds, sum } from "../report-figures.ts";

export const assets = (reports: ReadonlyArray<CiReport>): Array<Finding> => {
  const latest = reports.find((r) => r.catalogs.length > 0) ?? reports[0]!;
  const images = sum(latest.catalogs.map((c) => c.images));
  const vector = sum(latest.catalogs.map((c) => c.vectorPreserved));
  const sole = median(
    reports.map((r) => sum(r.builds.map((b) => b.categories.assets?.soleMs ?? 0))),
  );
  const task = median(
    reports.map((r) => sum(r.builds.map((b) => b.categories.assets?.taskMs ?? 0))),
  );
  const car = Math.max(0, ...latest.cars.map((c) => c.bytes));
  if (vector === 0 && sole < 30_000 && car < 20e6) return [];
  const save = vector > 0 && images > 0 ? sole * (vector / images) : null;
  if (vector > 0 && (save ?? 0) < 5_000 && car < 20e6) return [];
  const heavy = [...latest.catalogs]
    .sort((a, b) => b.vectorPreserved - a.vectorPreserved || b.bytes - a.bytes)
    .slice(0, 5);
  return [
    {
      kind: "assets",
      title:
        vector > 0
          ? `${plural(vector, "vector image")} with Preserve Vector Data slow the asset catalogs`
          : "Asset catalogs hold up the build",
      detail:
        `Asset catalog tasks take ${seconds(task)} of task time per build; for ${seconds(sole)} nothing else runs.` +
        (vector > 0
          ? ` ${vector} of ${images} images are SVG or PDF with Preserve Vector Data, which actool renders at every size and scale.`
          : "") +
        (car > 0 ? ` The largest Assets.car is ${mb(car)}.` : ""),
      fix:
        vector > 0
          ? "Turn off Preserve Vector Data where the image is only shown at one size, or ship those images as PNG (or text, e.g. emoji flags). The saving assumes asset time scales with the share of vector images."
          : "Move rarely changing images into a separate catalog or a resource bundle so they are not recompiled with every change.",
      saveMs: save === null ? null : Math.round(save),
      items: heavy.map((c) => ({
        name: c.path,
        value: `${c.images} images, ${c.vectorPreserved} vector-preserved, ${mb(c.bytes)}`,
      })),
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
