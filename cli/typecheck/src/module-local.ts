import {
  adviseSplits,
  type ModuleAdvice,
  type ModuleStat,
  type ModulesView,
  partFolders,
} from "@warmbuild/api/Modules";
import { seconds } from "@warmbuild/api/report-figures";
import { Effect } from "effect";
import { withCheckoutFiles } from "@warmbuild/core/checkout-files";
import { gitIfSucceeds } from "@warmbuild/selection/git";
import { moduleStructure } from "./module-structure.ts";

// Module advice from a checkout: its structure now, and the Swift files each of the last commits on
// the current branch's first-parent line changed (a squash-merged pull request is one commit).

// Separates the commits in `git log` output: no file name holds it.
const COMMIT_SEPARATOR = "\x01";

const git = (repo: string, args: ReadonlyArray<string>) =>
  gitIfSucceeds(repo, args).pipe(Effect.map((output) => output ?? ""));

// The Swift files of each commit in `git log --name-only --format=%x01` output.
export const swiftFilesPerCommit = (log: string): Array<Array<string>> =>
  log
    .split(COMMIT_SEPARATOR)
    .map((commit) =>
      commit
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.endsWith(".swift")),
    )
    .filter((files) => files.length > 0);

export const commitChanges = Effect.fn("commitChanges")(function* (repo: string, commits: number) {
  const log = yield* git(repo, [
    "log",
    "--first-parent",
    "--no-merges",
    `-n${commits}`,
    "--name-only",
    "--no-renames",
    "--format=%x01",
  ]);
  return swiftFilesPerCommit(log);
});

// Files moduleStructure reads: manifests to find the targets, and the Swift files in them.
const STRUCTURE_FILE = /\.swift$|(^|\/)project\.yml$|\.pbxproj$/;

export const localAdvice = Effect.fn("localAdvice")(function* (
  repo: string,
  commits: number,
  compileMs: ReadonlyMap<string, number>,
) {
  const listed = yield* git(repo, ["ls-files", "-z"]);
  const paths = listed.split("\0").filter(Boolean);
  const structures = yield* withCheckoutFiles(
    repo,
    paths.filter((path) => STRUCTURE_FILE.test(path)),
    (read) => moduleStructure(paths, read),
  );
  const changes = yield* commitChanges(repo, commits);
  const adviceFor = (structure: (typeof structures)[number]) =>
    adviseSplits(structure, changes, compileMs.get(structure.target) ?? null);
  return structures.map(adviceFor);
});

const pct = (x: number) => `${Math.round(x * 100)}%`;
const minutes = (ms: number) => (ms >= 60_000 ? `${(ms / 60_000).toFixed(1)} min` : seconds(ms));
const count = (n: number) => n.toLocaleString("en");

// Modules shown from CI; the rest are smaller.
const SHOWN_MODULES = 8;
// Folders and users named per split; more would not fit on the line.
const SHOWN_FOLDERS = 5;
const SHOWN_USERS = 5;
// Modules a module pulls in, named per line.
const SHOWN_PULLS = 4;

const ciModuleLines = (repository: string, view: ModulesView) => [
  `${repository}: modules that recompile most (recent CI jobs)`,
  "",
  ...view.modules.slice(0, SHOWN_MODULES).map((stat) => `  ${moduleLine(stat)}`),
  "",
];

const noAdvice = (view: ModulesView | null) =>
  view
    ? "No split to suggest yet: it needs a default-branch job's module structure and pull " +
      "requests that touch a big module."
    : "No module with 30 or more Swift files.";

const adviceHead = (advice: ModuleAdvice, changesLabel: string) => {
  const share = pct(advice.changes ? advice.touched / advice.changes : 0);
  const buildTime =
    advice.compileMs !== null ? `, ~${minutes(advice.compileMs)} of build time when it misses` : "";
  return (
    `${advice.target}: ${advice.fileCount} files, ${count(advice.lines)} lines; ` +
    `${advice.touched} of ${advice.changes} ${changesLabel} touched it (${share})${buildTime}`
  );
};

type Split = ModuleAdvice["splits"][number];

const splitSaving = (advice: ModuleAdvice, split: Split, changesLabel: string) => {
  const spared = `${pct(split.sparedShare)} of the ${changesLabel} that touch ${advice.target}`;
  if (advice.compileMs !== null) return `would save ~${minutes(split.saveMs)} on ${spared}`;
  return `would have come from the cache on ${spared} (${split.spared} of ${advice.touched})`;
};

const splitLine = (advice: ModuleAdvice, split: Split, changesLabel: string) => {
  const folders = partFolders(advice.root, split.files)
    .map((part) => `${part.folder} (${part.files})`)
    .slice(0, SHOWN_FOLDERS)
    .join(", ");
  const usedBy = split.usedBy.length
    ? split.usedBy.slice(0, SHOWN_USERS).join(", ")
    : "nothing else in the module";
  const pulledIn = split.pulledIn ? " and what it uses" : "";
  return (
    `  - ${split.folder}${pulledIn}: ${split.fileCount} files, ${count(split.lines)} lines ` +
    `(${folders}); used by ${usedBy}. ` +
    `Moving them to a package ${splitSaving(advice, split, changesLabel)}.`
  );
};

const adviceLines = (advice: ModuleAdvice, changesLabel: string) => {
  const none = "  no part of it could move out on its own (every folder needs most of the module)";
  const splits = advice.splits.map((split) => splitLine(advice, split, changesLabel));
  return [adviceHead(advice, changesLabel), ...(splits.length ? splits : [none]), ""];
};

export const formatModules = (
  repository: string,
  view: ModulesView | null,
  local: ReadonlyArray<ModuleAdvice> | null,
  changesLabel: string,
): Array<string> => {
  const fromCi = view && view.modules.length ? ciModuleLines(repository, view) : [];
  const advice = local ?? view?.advice ?? [];
  if (advice.length === 0) return [...fromCi, noAdvice(view)];
  return [...fromCi, ...advice.flatMap((entry) => adviceLines(entry, changesLabel))];
};

const pullsText = (stat: ModuleStat) => {
  if (!stat.pulls.length) return "";
  const pulls = stat.pulls.slice(0, SHOWN_PULLS);
  const shares = pulls.map((pull) => `${pull.target} (${pct(pull.share)})`);
  return `; recompiles with ${shares.join(", ")}`;
};

export const moduleLine = (stat: ModuleStat) =>
  `${stat.target}: missed in ${stat.missJobs} of ${stat.jobs} jobs ` +
  `(${stat.prs} pull request${stat.prs === 1 ? "" : "s"}), ${minutes(stat.compileMs)} per miss, ` +
  `${minutes(stat.totalMs)} in all${pullsText(stat)}`;
