import { adviseSplits, partFolders, type ModuleAdvice, type ModuleStat, type ModulesView } from "@warmbuild/api/Modules";
import { seconds } from "@warmbuild/api/Findings";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { moduleStructure } from "./Structure.ts";

// Module advice from a checkout: its structure now, and the Swift files each of the last commits on
// the current branch's first-parent line changed (a squash-merged pull request is one commit).

const git = (repo: string, args: ReadonlyArray<string>) => {
  const r = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", maxBuffer: 512 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : "";
};

export const commitChanges = (repo: string, commits: number): Array<Array<string>> =>
  git(repo, ["log", "--first-parent", "--no-merges", `-n${commits}`, "--name-only", "--no-renames", "--format=%x01"])
    .split("\x01")
    .map((c) => c.split("\n").map((l) => l.trim()).filter((l) => l.endsWith(".swift")))
    .filter((c) => c.length > 0);

export const localAdvice = (repo: string, commits: number, compileMs: ReadonlyMap<string, number>): Array<ModuleAdvice> => {
  const paths = git(repo, ["ls-files", "-z"]).split("\0").filter(Boolean);
  const read = (p: string) => {
    try {
      return readFileSync(join(repo, p), "utf8");
    } catch {
      return null;
    }
  };
  const changes = commitChanges(repo, commits);
  return moduleStructure(paths, read).map((s) => adviseSplits(s, changes, compileMs.get(s.target) ?? null));
};

const pct = (x: number) => `${Math.round(x * 100)}%`;
const minutes = (ms: number) => (ms >= 60_000 ? `${(ms / 60_000).toFixed(1)} min` : seconds(ms));

export const formatModules = (repository: string, view: ModulesView | null, local: ReadonlyArray<ModuleAdvice> | null, changesLabel: string): Array<string> => {
  const lines: Array<string> = [];
  if (view && view.modules.length) {
    lines.push(`${repository}: modules that recompile most (recent CI jobs)`, "");
    for (const m of view.modules.slice(0, 8)) lines.push(`  ${moduleLine(m)}`);
    lines.push("");
  }
  const advice = local ?? view?.advice ?? [];
  if (advice.length === 0) {
    lines.push(view ? "No split to suggest yet: it needs a default-branch job's module structure and pull requests that touch a big module." : "No module with 30 or more Swift files.");
    return lines;
  }
  for (const a of advice) {
    lines.push(
      `${a.target}: ${a.fileCount} files, ${a.lines.toLocaleString("en")} lines; ${a.touched} of ${a.changes} ${changesLabel} touched it (${pct(a.changes ? a.touched / a.changes : 0)})` +
        (a.compileMs !== null ? `, ~${minutes(a.compileMs)} of build time when it misses` : ""),
    );
    if (a.splits.length === 0) lines.push("  no part of it could move out on its own (every folder needs most of the module)");
    for (const s of a.splits) {
      const save = a.compileMs !== null ? `would save ~${minutes(s.saveMs)} on ${pct(s.sparedShare)} of the ${changesLabel} that touch ${a.target}` : `would have come from the cache on ${pct(s.sparedShare)} of the ${changesLabel} that touch ${a.target} (${s.spared} of ${a.touched})`;
      const root = a.root;
      const from = partFolders(root, s.files).map((f) => `${f.folder} (${f.files})`).slice(0, 5).join(", ");
      lines.push(
        `  - ${s.folder}${s.pulledIn ? " and what it uses" : ""}: ${s.fileCount} files, ${s.lines.toLocaleString("en")} lines (${from}); used by ${s.usedBy.length ? s.usedBy.slice(0, 5).join(", ") : "nothing else in the module"}. Moving them to a package ${save}.`,
      );
    }
    lines.push("");
  }
  return lines;
};

export const moduleLine = (m: ModuleStat) =>
  `${m.target}: missed in ${m.missJobs} of ${m.jobs} jobs (${m.prs} pull request${m.prs === 1 ? "" : "s"}), ${minutes(m.compileMs)} per miss, ${minutes(m.totalMs)} in all` +
  (m.pulls.length ? `; recompiles with ${m.pulls.slice(0, 4).map((p) => `${p.target} (${pct(p.share)})`).join(", ")}` : "");
