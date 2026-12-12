import { dirname } from "node:path";
import { Clock, Effect, Path, Schema } from "effect";
import { withCheckoutFiles } from "@warmbuild/core/checkout-files";
import { githubEventName } from "@warmbuild/core/environment-variables";
import { exists, readTextIfPresent } from "@warmbuild/core/files";
import { changedPaths, gitIfSucceeds, resolveBase } from "@warmbuild/selection/git";
import { stripSwift } from "@warmbuild/selection/swift-source";
import { type TargetIndex, targetIndex } from "./targets.ts";

// Type-check timing for a pull request, decided in the Action's main step.
//
// The compiler times functions and expressions only with -warn-long-function-bodies and
// -warn-long-expression-type-checking. Every frontend flag is part of the compilation cache key
// (measured with swiftc 6.4 -cache-compile-job: each of these flags, -debug-time-function-bodies
// and -stats-output-dir changes the key; only output paths such as -serialize-diagnostics-path do
// not).
// Turned on for a whole build, a pull request would miss the cache for every Swift file. So:
// - pull requests only: the default branch fills the cache and never gets the flags;
// - only the targets with Swift files the pull request changed, which miss for those files anyway
//   (their other files miss too: that is the cost, reported as the timed targets);
// - not where warnings are errors: the timings are warnings, and with
//   SWIFT_TREAT_WARNINGS_AS_ERRORS or -warnings-as-errors they would fail the build. The xcconfig
//   adds them only when the target's SWIFT_TREAT_WARNINGS_AS_ERRORS is NO, and a package or
//   project that passes -warnings-as-errors itself is left out here.
// -debug-time-function-bodies would avoid the warnings, but it prints to the compiler's stderr,
// which Xcode 26+ does not keep for its in-process Swift compiles.

export const PLAN_VERSION = 1;
export const DEFAULT_THRESHOLD_MS = 100;
export const DEFAULT_WARN_MS = 1000;
// Unchanged Swift files a timed target may hold: each compiles without the cache in that job.
export const DEFAULT_MAX_FILES = 60;
// More timed targets than this and most of the pull request's build would miss the cache.
const MAX_TARGETS = 30;

const LineRange = Schema.Tuple([Schema.Number, Schema.Number]);

// What `warmbuild typecheck plan --out` writes for the post step (WARMBUILD_TYPECHECK).
export const TypecheckPlan = Schema.Struct({
  version: Schema.Number,
  createdAt: Schema.Number,
  base: Schema.NullOr(Schema.String),
  thresholdMs: Schema.Number,
  warnMs: Schema.Number,
  // TARGET_NAMEs that get the flags.
  targets: Schema.Array(Schema.String),
  // Changed Swift files (relative to the repository) → the head's changed line ranges, and
  // whether the file is new.
  files: Schema.Record(
    Schema.String,
    Schema.Struct({ ranges: Schema.Array(LineRange), added: Schema.Boolean }),
  ),
  // Why nothing is timed, or null.
  off: Schema.NullOr(Schema.String),
  // Changed Swift files no target was found for.
  unmapped: Schema.Array(Schema.String),
  // Targets left out because timing them would recompile too many unchanged files without the
  // cache, with that number.
  skipped: Schema.optional(
    Schema.Array(Schema.Struct({ target: Schema.String, files: Schema.Number })),
  ),
});
export type TypecheckPlan = typeof TypecheckPlan.Type;

// Lines of the head side that a unified diff with no context adds or changes, per file.
interface ChangedFile {
  ranges: Array<[number, number]>;
  added: boolean;
}

const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;

// The head lines a hunk header covers, or undefined for a pure deletion.
const hunkRange = (line: string): [number, number] | undefined => {
  const match = HUNK.exec(line);
  if (!match) return undefined;
  const start = Number(match[1]);
  const count = match[2] === undefined ? 1 : Number(match[2]);
  return count > 0 ? [start, start + count - 1] : undefined;
};

export const changedRanges = (diff: string): Map<string, ChangedFile> => {
  const files = new Map<string, ChangedFile>();
  let current: ChangedFile | null = null;
  let fromNull = false;
  for (const line of diff.split("\n")) {
    if (line.startsWith("--- ")) {
      fromNull = line === "--- /dev/null";
    } else if (line.startsWith("+++ ")) {
      const path = line.startsWith("+++ b/") ? line.slice("+++ b/".length) : null;
      current = path ? { ranges: [], added: fromNull } : null;
      if (path && current) files.set(path, current);
    } else if (line.startsWith("@@ ") && current) {
      const range = hunkRange(line);
      if (range) current.ranges.push(range);
    }
  }
  return files;
};

const WARNINGS_AS_ERRORS = /-warnings-as-errors\b|treatAllWarnings\s*\(\s*as\s*:\s*\.error/;
// Files that can make a package's, project's or configuration's warnings errors.
const BUILD_SETTINGS_FILE = /(^|\/)(Package\.swift|project\.yml|project\.pbxproj)$|\.xcconfig$/;
const PACKAGE_MANIFEST = /(^|\/)Package(@swift-[\d.]+)?\.swift$/;
const PULL_REQUEST_EVENT = /^pull_request/;
const SETS_SWIFT_FLAGS = /^\s*OTHER_SWIFT_FLAGS\b/m;

export interface PlanOptions {
  readonly repo: string;
  readonly thresholdMs?: number;
  readonly warnMs?: number;
  readonly maxFiles?: number;
  // An xcconfig the job set before the Action: one that sets OTHER_SWIFT_FLAGS would be overridden.
  readonly previousXcconfig?: string | undefined;
  readonly now?: number;
}

const isSwiftSource = (path: string) => path.endsWith(".swift") && !PACKAGE_MANIFEST.test(path);

const nulSeparated = (text: string | null) => (text ?? "").split("\0").filter(Boolean);

// A plan with the thresholds, the time and what the step found so far.
const planWith = (o: PlanOptions, createdAt: number) => {
  const thresholdMs = Math.max(1, Math.round(o.thresholdMs ?? DEFAULT_THRESHOLD_MS));
  const warnMs = Math.max(thresholdMs, Math.round(o.warnMs ?? DEFAULT_WARN_MS));
  return (rest: Partial<TypecheckPlan>): TypecheckPlan => ({
    version: PLAN_VERSION,
    createdAt,
    base: null,
    thresholdMs,
    warnMs,
    targets: [],
    files: {},
    off: null,
    unmapped: [],
    ...rest,
  });
};

const xcconfigSetsSwiftFlags = (file: string | undefined) =>
  Effect.gen(function* () {
    if (!file) return false;
    const text = yield* readTextIfPresent(file);
    return text !== undefined && SETS_SWIFT_FLAGS.test(text);
  });

// The changed Swift sources that still exist, with their changed line ranges.
const changedSwiftFiles = (repo: string, base: string) =>
  Effect.gen(function* () {
    const pathService = yield* Path.Path;
    const changed = (yield* changedPaths(repo, base, false)).filter(isSwiftSource);
    const present = yield* Effect.forEach(changed, (path) => exists(pathService.join(repo, path)));
    const swift = changed.filter((_, index) => present[index]);
    if (swift.length === 0) return { swift, files: {} };
    const diffArgs = ["diff", "-U0", "--no-renames", "--no-color", base, "HEAD", "--", ...swift];
    const ranges = changedRanges((yield* gitIfSucceeds(repo, diffArgs)) ?? "");
    const noRanges: ChangedFile = { ranges: [], added: false };
    const files = Object.fromEntries(swift.map((path) => [path, ranges.get(path) ?? noRanges]));
    return { swift, files };
  });

interface Checkout {
  readonly paths: ReadonlyArray<string>;
  readonly index: TargetIndex;
  // Files that make warnings errors themselves.
  readonly strict: ReadonlyArray<string>;
}

const readCheckout = (repo: string) =>
  Effect.gen(function* () {
    const paths = nulSeparated(yield* gitIfSucceeds(repo, ["ls-files", "-z"]));
    const settingsFiles = paths.filter((path) => BUILD_SETTINGS_FILE.test(path));
    return yield* withCheckoutFiles(repo, settingsFiles, (read): Checkout => {
      const strict = settingsFiles.filter((path) => WARNINGS_AS_ERRORS.test(read(path) ?? ""));
      return { paths, index: targetIndex(paths, read), strict };
    });
  });

const directoryOf = (path: string) => (dirname(path) === "." ? "" : dirname(path));

const inDirectory = (directory: string, path: string) =>
  directory === "" || path.startsWith(`${directory}/`);

// The targets the changed files are in, leaving out packages that make warnings errors.
const changedTargets = (
  swift: ReadonlyArray<string>,
  index: TargetIndex,
  strictPackages: ReadonlyArray<string>,
) => {
  const targets = new Set<string>();
  const unmapped: Array<string> = [];
  for (const file of swift) {
    if (strictPackages.some((directory) => inDirectory(directory, file))) continue;
    const fileTargets = index.targetsOf(file);
    if (fileTargets.length === 0) unmapped.push(file);
    for (const target of fileTargets) targets.add(target);
  }
  return { targets, unmapped };
};

// What timing a target costs: its unchanged files, which would have come from the cache.
const unchangedFilesPerTarget = (
  checkout: Checkout,
  swift: ReadonlyArray<string>,
  targets: ReadonlySet<string>,
) => {
  const changed = new Set(swift);
  const counts = new Map<string, number>();
  const unchanged = checkout.paths.filter((path) => isSwiftSource(path) && !changed.has(path));
  for (const path of unchanged) {
    const timed = checkout.index.targetsOf(path).filter((target) => targets.has(target));
    for (const target of timed) counts.set(target, (counts.get(target) ?? 0) + 1);
  }
  return counts;
};

export const planTypecheck = Effect.fn("planTypecheck")(function* (o: PlanOptions) {
  const plan = planWith(o, o.now ?? (yield* Clock.currentTimeMillis));
  const event = (yield* githubEventName) ?? "";
  if (!PULL_REQUEST_EVENT.test(event)) {
    return plan({
      off: "not a pull request (the default branch fills the cache with its usual settings)",
    });
  }
  if (yield* xcconfigSetsSwiftFlags(o.previousXcconfig)) {
    return plan({ off: "the job's own XCODE_XCCONFIG_FILE sets OTHER_SWIFT_FLAGS" });
  }
  const resolved = yield* resolveBase(o.repo, null);
  if (!resolved) return plan({ off: "no base commit to compare with" });
  const base = resolved.rev;
  const { swift, files } = yield* changedSwiftFiles(o.repo, base);
  if (swift.length === 0) return plan({ base, off: "the pull request changes no Swift file" });
  const checkout = yield* readCheckout(o.repo);
  const strictProject = checkout.strict.find((path) => !path.endsWith("Package.swift"));
  if (strictProject) {
    const off = `${strictProject} treats warnings as errors, and the timings are warnings`;
    return plan({ base, files, off });
  }
  const strictPackages = checkout.strict.map(directoryOf);
  const { targets, unmapped } = changedTargets(swift, checkout.index, strictPackages);
  if (targets.size === 0) {
    const off = strictPackages.length
      ? "the changed files' packages treat warnings as errors"
      : "no build target found for the changed Swift files";
    return plan({ base, files, unmapped, off });
  }
  const maxFiles = Math.max(0, Math.round(o.maxFiles ?? DEFAULT_MAX_FILES));
  const unchanged = unchangedFilesPerTarget(checkout, swift, targets);
  const unchangedIn = (target: string) => unchanged.get(target) ?? 0;
  const sorted = [...targets].sort();
  const skipped = sorted
    .filter((target) => unchangedIn(target) > maxFiles)
    .map((target) => ({ target, files: unchangedIn(target) }));
  const timed = sorted.filter((target) => unchangedIn(target) <= maxFiles);
  if (timed.length === 0) {
    const off =
      `the changed targets hold more than ${maxFiles} unchanged Swift files, ` +
      "which would compile without the cache";
    return plan({ base, files, unmapped, skipped, off });
  }
  if (timed.length > MAX_TARGETS) {
    const off =
      `the pull request changes ${timed.length} targets ` +
      "(timing more would cost most of the cache)";
    return plan({ base, files, off });
  }
  return plan({ base, files, targets: timed, unmapped, skipped });
});

// TARGET_NAME as an xcconfig setting name: Xcode's :c99extidentifier turns everything else into _.
export const c99 = (name: string) => name.replace(/[^A-Za-z0-9_]/g, "_").replace(/^([0-9])/, "_$1");

// The xcconfig lines that time type-checking in the plan's targets and nowhere else. A target whose
// SWIFT_TREAT_WARNINGS_AS_ERRORS is anything but NO (or empty) resolves to an undefined setting, so
// it gets nothing.
export const xcconfigLines = (plan: TypecheckPlan): Array<string> => {
  if (plan.targets.length === 0) return [];
  const flags = [
    `-Xfrontend -warn-long-function-bodies=${plan.thresholdMs}`,
    `-Xfrontend -warn-long-expression-type-checking=${plan.thresholdMs}`,
  ].join(" ");
  // Resolves to FLAGS_NO, which is defined, only where warnings are not errors.
  const whenWarningsAreNotErrors =
    "$(WARMBUILD_TYPECHECK_FLAGS_$(SWIFT_TREAT_WARNINGS_AS_ERRORS:default=NO))";
  const targetLines = [...new Set(plan.targets.map(c99))].map(
    (target) => `WARMBUILD_TYPECHECK_TARGET_${target} = ${whenWarningsAreNotErrors}`,
  );
  return [
    `WARMBUILD_TYPECHECK_FLAGS_NO = ${flags}`,
    ...targetLines,
    "OTHER_SWIFT_FLAGS = $(inherited) " +
      "$(WARMBUILD_TYPECHECK_TARGET_$(TARGET_NAME:c99extidentifier))",
  ];
};

// The lines of the declaration that starts at `line`:`column` (1-based), through its closing brace;
// just that line when no body follows.
// The offset each line of `text` starts at.
const lineStartsOf = (text: string) => {
  const starts = [0];
  for (const match of text.matchAll(/\n/g)) starts.push(match.index + 1);
  return starts;
};

// The 1-based line holding `offset`, by binary search over the line starts.
const lineAt = (lineStarts: ReadonlyArray<number>, offset: number) => {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (lineStarts[middle]! <= offset) low = middle;
    else high = middle - 1;
  }
  return low + 1;
};

// How far past a declaration's start its body's brace may be: signatures are not longer.
const MAX_SIGNATURE_LENGTH = 2000;

// The body's brace: the first { after the declaration, before a ;, a } or a blank line ends it.
const bodyBrace = (text: string, start: number) => {
  const end = Math.min(text.length, start + MAX_SIGNATURE_LENGTH);
  for (let at = start; at < end; at++) {
    const char = text[at];
    if (char === "{") return at;
    if (char === ";" || char === "}") return -1;
    if (char === "\n" && text[at + 1] === "\n") return -1;
  }
  return -1;
};

// The offset of the brace that closes the one at `open`, or the text's last offset.
const closingBrace = (text: string, open: number) => {
  let depth = 0;
  for (let at = open; at < text.length; at++) {
    if (text[at] === "{") depth += 1;
    if (text[at] !== "}") continue;
    depth -= 1;
    if (depth === 0) return at;
  }
  return text.length - 1;
};

export const bodyRange = (source: string, line: number, column: number): [number, number] => {
  const text = stripSwift(source);
  const lineStarts = lineStartsOf(text);
  const start = (lineStarts[line - 1] ?? text.length) + Math.max(0, column - 1);
  const open = bodyBrace(text, start);
  if (open < 0) return [line, line];
  return [line, lineAt(lineStarts, closingBrace(text, open))];
};

// How a declaration named `identifier` starts: `init(`/`subscript(`, or `var`/`let`/`func`/`case`.
const declarationPattern = (identifier: string) => {
  const escaped = identifier.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (identifier === "init" || identifier === "subscript") {
    return new RegExp(String.raw`\b${escaped}\s*[(<]`, "g");
  }
  return new RegExp(String.raw`\b(?:var|let|func|case)\s+${escaped}\b`, "g");
};

// Which declaration named `identifier` (by var/let/func/init/subscript) in the file the one at
// `line` is.
export const nthDeclaration = (source: string, name: string, line: number): number => {
  const identifier = /'([^'(]+)/.exec(name)?.[1]?.trim();
  if (!identifier) return 0;
  const before = stripSwift(source).split("\n").slice(0, Math.max(0, line - 1)).join("\n");
  return [...before.matchAll(declarationPattern(identifier))].length;
};

type LineRanges = ReadonlyArray<readonly [number, number]>;

export const overlaps = (ranges: LineRanges, from: number, to: number) =>
  ranges.some(([first, last]) => first <= to && last >= from);

const inRanges = (ranges: LineRanges, line: number) =>
  ranges.some(([first, last]) => first <= line && line <= last);

export const covered = (ranges: LineRanges, from: number, to: number) => {
  for (let line = from; line <= to; line++) {
    if (!inRanges(ranges, line)) return false;
  }
  return true;
};
