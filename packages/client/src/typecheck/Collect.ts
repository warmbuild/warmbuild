import type { BuildLog } from "@warmbuild/api/CiReport";
import type { TypecheckEntry, TypecheckRun } from "@warmbuild/api/Typecheck";
import { readFileSync, realpathSync } from "node:fs";
import { basename, join } from "node:path";
import { SOURCE_ROOT } from "../Flags.ts";
import { PLAN_VERSION, bodyRange, covered, nthDeclaration, overlaps, type TypecheckPlan } from "./Plan.ts";

// Makes the builds' type-check entries fit to leave the machine (paths relative to the checkout,
// or the bare file name), and marks the ones in code the pull request changed.

const readPlan = (file: string | undefined): TypecheckPlan | null => {
  if (!file) return null;
  try {
    const p = JSON.parse(readFileSync(file, "utf8")) as TypecheckPlan;
    return p.version === PLAN_VERSION ? p : null;
  } catch {
    return null;
  }
};

const realpath = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

export const relativeTo = (roots: ReadonlyArray<string>) => (path: string) => {
  for (const r of roots) {
    const prefix = r.endsWith("/") ? r : `${r}/`;
    if (path.startsWith(prefix)) return path.slice(prefix.length);
  }
  return basename(path);
};

export const finishTypecheck = (
  builds: ReadonlyArray<BuildLog>,
  workspace: string,
  planFile: string | undefined,
): { readonly builds: Array<BuildLog>; readonly run: TypecheckRun | null; readonly changed: Array<string> | null } => {
  const plan = readPlan(planFile);
  const rel = relativeTo([...new Set([workspace, realpath(workspace), SOURCE_ROOT, "/private" + SOURCE_ROOT])]);
  const sources = new Map<string, string | null>();
  const source = (file: string) => {
    if (!sources.has(file)) {
      try {
        sources.set(file, readFileSync(join(workspace, file), "utf8"));
      } catch {
        sources.set(file, null);
      }
    }
    return sources.get(file) ?? null;
  };
  const finish = (e: TypecheckEntry): TypecheckEntry => {
    const file = rel(e.file).slice(0, 300);
    const text = source(file);
    const nth = e.kind === "function" && text ? nthDeclaration(text, e.name, e.line) : undefined;
    const changes = plan?.files[file];
    if (!changes) return { ...e, file, ...(nth !== undefined ? { nth } : {}), ...(plan ? { changed: false } : {}) };
    const [from, to] = e.kind === "function" && text ? bodyRange(text, e.line, e.column) : [e.line, e.line];
    const changed = changes.added || overlaps(changes.ranges, from, to);
    return { ...e, file, ...(nth !== undefined ? { nth } : {}), changed, added: changes.added || (changed && covered(changes.ranges, from, to)) };
  };
  return {
    builds: builds.map((b) => (b.typecheck?.length ? { ...b, typecheck: b.typecheck.map(finish) } : b)),
    // The pull request's changed Swift files, for module advice.
    changed: plan && plan.base ? Object.keys(plan.files).slice(0, 500).map((f) => f.slice(0, 300)) : null,
    run: plan ? { thresholdMs: plan.thresholdMs, warnMs: plan.warnMs, targets: plan.targets.slice(0, 200).map((t) => t.slice(0, 300)), off: plan.off?.slice(0, 300) ?? null, base: plan.base, ...(plan.skipped?.length ? { skipped: plan.skipped.slice(0, 50).map((x) => ({ target: x.target.slice(0, 300), files: x.files })) } : {}) } : null,
  };
};
