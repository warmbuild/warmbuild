import type { CiReport, CompilerCrash } from "../ci-report/ci-report.ts";
import type { Finding } from "./findings.ts";
import { modulesView, partFolders } from "../ci-report/modules.ts";
import { entriesOf, typecheckView } from "../ci-report/typecheck.ts";
import { compileParallelism, median, plural, seconds } from "../report-figures.ts";

export const typecheck = (reports: ReadonlyArray<CiReport>): Array<Finding> => {
  const view = typecheckView(reports);
  if (!view) return [];
  const out: Array<Finding> = [];
  if (view.errors.length > 0) {
    out.push({
      kind: "typecheck-errors",
      title: `The compiler gave up type-checking in ${plural(view.errorJobs, "recent job")}`,
      detail:
        '"Unable to type-check this expression in reasonable time" fails the build. The limit counts the type checker\'s work, so an expression that passes on one change can fail after a small edit nearby.',
      fix: "Split the expression into smaller ones with explicit types: annotate literals and closure results, move long chains of operators or modifiers into separate lets or helper views.",
      saveMs: null,
      items: view.errors.slice(0, 8).map((e) => ({
        name: `${e.file}:${e.line}`,
        value: e.pr !== null ? `PR #${e.pr}` : `run ${e.runId}`,
      })),
    });
  }
  const slow = view.slowest.filter((f) => f.ms >= 500);
  if (slow.length > 0) {
    const factor = median(reports.filter((r) => entriesOf(r).length > 0).map(compileParallelism));
    const save = slow.reduce((a, f) => a + Math.max(0, f.ms - 100), 0) * (factor || 1);
    out.push({
      kind: "slow-typecheck",
      title: `${plural(slow.length, "function")} take${slow.length === 1 ? "s" : ""} over half a second to type-check`,
      detail: `Timed in pull requests that changed their targets (${plural(view.measuredJobs, "job")}). Every build that recompiles these files spends this time before it can generate code.`,
      fix: "Give the type checker less to infer: types on literals and closures, shorter operator chains, smaller result-builder bodies (split a long SwiftUI body into subviews). The saving assumes each gets down to 100 ms, scaled by how parallel compilation is, for builds that recompile them.",
      saveMs: Math.round(save),
      items: slow.slice(0, 8).map((f) => ({
        name: `${f.file}:${f.line} ${f.name}`,
        value: `${seconds(f.ms)}${f.jobs > 1 ? ` (median of ${f.jobs})` : ""}`,
      })),
    });
  }
  return out;
};

export const moduleSplit = (reports: ReadonlyArray<CiReport>): Array<Finding> => {
  const view = modulesView(reports);
  const a = view?.advice[0];
  const best = a?.splits[0];
  if (!view || !a || !best || a.compileMs === null) return [];
  const stat = view.modules.find((m) => m.target === a.target);
  const perJob = a.changes > 0 ? best.saveMs * (best.spared / a.changes) : 0;
  if (perJob < 2_000) return [];
  const from = partFolders(a.root, best.files)
    .slice(0, 4)
    .map((f) => `${f.folder} (${f.files})`)
    .join(", ");
  return [
    {
      kind: "module-split",
      title: `${a.target} recompiles in full on ${plural(a.touched, "pull request")} out of ${a.changes}`,
      detail:
        `A change to any of its ${a.fileCount} files misses the cache for every compile job of it, all ${a.lines.toLocaleString("en")} lines (each job's key covers every file of the module; about ${seconds(a.compileMs)} of build time per miss` +
        (stat
          ? `; it missed in ${stat.missJobs} of ${stat.jobs} jobs${
              stat.pulls.length
                ? `, and ${stat.pulls
                    .slice(0, 3)
                    .map((p) => p.target)
                    .join(", ")} recompiled with it`
                : ""
            }`
          : "") +
        `). ${best.fileCount} of its files (${from}) need nothing else from it, and ${best.spared} of those ${a.touched} pull requests changed none of them.`,
      fix: `Move ${best.folder}${best.pulledIn ? " and the files it uses" : ""} into a Swift package that ${a.target} imports. The saving assumes the module's compile time scales with its lines and counts only pull requests that would not touch the package.`,
      saveMs: Math.round(perJob),
      items: a.splits.map((x) => ({
        name: x.folder,
        value: `${x.fileCount} files, ~${seconds(x.saveMs)} on ${Math.round(x.sparedShare * 100)}% of the PRs that touch ${a.target}`,
      })),
    },
  ];
};

const MAX_CRASH_ITEMS = 6;

export const compilerCrashes = (reports: ReadonlyArray<CiReport>): Array<Finding> => {
  const crashes = new Map<string, CompilerCrash>();
  for (const build of reports[0]!.builds) {
    for (const crash of build.compilerCrashes ?? [])
      crashes.set(`${crash.file}:${crash.line}`, crash);
  }
  if (crashes.size === 0) return [];
  const hidden = [...crashes.values()].filter((crash) => crash.hidesDiagnostic).length;
  const items = [...crashes].slice(0, MAX_CRASH_ITEMS).map(([place, crash]) => ({
    name: place,
    value: crash.target ? `in ${crash.target}` : "target unknown",
  }));
  if (hidden === 0) {
    return [
      {
        kind: "compiler-crash",
        title: `The Swift compiler crashed in ${plural(crashes.size, "place")}`,
        detail: "It crashed while type-checking these statements; the stack is in the build log.",
        fix: "Simplify the statement, or build it with another Xcode to see whether the crash is its own.",
        saveMs: null,
        items,
      },
    ];
  }
  return [
    {
      kind: "compiler-crash",
      title: `The Swift compiler crashed instead of printing ${plural(hidden, "diagnostic")}`,
      detail:
        "The compiler had an error, or only a warning, for these statements and crashed while " +
        "recording it for the compilation cache, so the build failed without the message. " +
        "Xcode 26's compiler does this when a prefix map renames the source files; Xcode 27's " +
        "does not.",
      fix:
        "Update the Warmbuild Action: it no longer maps source paths for Xcode 26. To read the " +
        "message now, run that xcodebuild once without Warmbuild's settings " +
        "(env -u XCODE_XCCONFIG_FILE xcodebuild …; a setting on the command line does not " +
        "override them).",
      saveMs: null,
      items,
    },
  ];
};
