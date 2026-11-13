import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { changedPaths, resolveBase } from "../selection/Git.ts";
import { stripSwift } from "../selection/SwiftSource.ts";
import { targetIndex } from "./Targets.ts";

// Type-check timing for a pull request, decided in the Action's main step.
//
// The compiler times functions and expressions only with -warn-long-function-bodies and
// -warn-long-expression-type-checking. Every frontend flag is part of the compilation cache key
// (measured with swiftc 6.4 -cache-compile-job: each of these flags, -debug-time-function-bodies and
// -stats-output-dir changes the key; only output paths such as -serialize-diagnostics-path do not).
// Turned on for a whole build, a pull request would miss the cache for every Swift file. So:
// - pull requests only: the default branch fills the cache and never gets the flags;
// - only the targets with Swift files the pull request changed, which miss for those files anyway
//   (their other files miss too: that is the cost, reported as the timed targets);
// - not where warnings are errors: the timings are warnings, and with SWIFT_TREAT_WARNINGS_AS_ERRORS
//   or -warnings-as-errors they would fail the build. The xcconfig adds them only when the target's
//   SWIFT_TREAT_WARNINGS_AS_ERRORS is NO, and a package or project that passes -warnings-as-errors
//   itself is left out here.
// -debug-time-function-bodies would avoid the warnings, but it prints to the compiler's stderr, which
// Xcode 26+ does not keep for its in-process Swift compiles.

export const PLAN_VERSION = 1;
export const DEFAULT_THRESHOLD_MS = 100;
export const DEFAULT_WARN_MS = 1000;
// Unchanged Swift files a timed target may hold: each compiles without the cache in that job.
export const DEFAULT_MAX_FILES = 60;
const MAX_TARGETS = 30;

export interface TypecheckPlan {
  readonly version: number;
  readonly createdAt: number;
  readonly base: string | null;
  readonly thresholdMs: number;
  readonly warnMs: number;
  // TARGET_NAMEs that get the flags.
  readonly targets: ReadonlyArray<string>;
  // Changed Swift files (relative to the repository) → the head's changed line ranges, and whether the
  // file is new.
  readonly files: Readonly<Record<string, { readonly ranges: ReadonlyArray<readonly [number, number]>; readonly added: boolean }>>;
  // Why nothing is timed, or null.
  readonly off: string | null;
  // Changed Swift files no target was found for.
  readonly unmapped: ReadonlyArray<string>;
  // Targets left out because timing them would recompile too many unchanged files without the cache,
  // with that number.
  readonly skipped?: ReadonlyArray<{ readonly target: string; readonly files: number }>;
}

const git = (repo: string, args: ReadonlyArray<string>) => {
  const r = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : null;
};

// Lines of the head side that a unified diff with no context adds or changes, per file.
export const changedRanges = (diff: string): Map<string, { ranges: Array<[number, number]>; added: boolean }> => {
  const out = new Map<string, { ranges: Array<[number, number]>; added: boolean }>();
  let current: { ranges: Array<[number, number]>; added: boolean } | null = null;
  let fromNull = false;
  for (const line of diff.split("\n")) {
    if (line.startsWith("--- ")) fromNull = line === "--- /dev/null";
    else if (line.startsWith("+++ ")) {
      const path = line.startsWith("+++ b/") ? line.slice(6) : null;
      current = path ? { ranges: [], added: fromNull } : null;
      if (path && current) out.set(path, current);
    } else if (line.startsWith("@@ ") && current) {
      const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (!m) continue;
      const start = Number(m[1]);
      const count = m[2] === undefined ? 1 : Number(m[2]);
      if (count > 0) current.ranges.push([start, start + count - 1]);
    }
  }
  return out;
};

const WARNINGS_AS_ERRORS = /-warnings-as-errors\b|treatAllWarnings\s*\(\s*as\s*:\s*\.error/;

export interface PlanOptions {
  readonly repo: string;
  readonly env: NodeJS.ProcessEnv;
  readonly thresholdMs?: number;
  readonly warnMs?: number;
  readonly maxFiles?: number;
  // An xcconfig the job set before the Action: one that sets OTHER_SWIFT_FLAGS would be overridden.
  readonly previousXcconfig?: string | undefined;
  readonly now?: number;
}

export const planTypecheck = (o: PlanOptions): TypecheckPlan => {
  const thresholdMs = Math.max(1, Math.round(o.thresholdMs ?? DEFAULT_THRESHOLD_MS));
  const warnMs = Math.max(thresholdMs, Math.round(o.warnMs ?? DEFAULT_WARN_MS));
  const plan = (rest: Partial<TypecheckPlan>): TypecheckPlan => ({
    version: PLAN_VERSION,
    createdAt: o.now ?? Date.now(),
    base: null,
    thresholdMs,
    warnMs,
    targets: [],
    files: {},
    off: null,
    unmapped: [],
    ...rest,
  });
  if (!/^pull_request/.test(o.env.GITHUB_EVENT_NAME ?? "")) return plan({ off: "not a pull request (the default branch fills the cache with its usual settings)" });
  if (o.previousXcconfig && existsSync(o.previousXcconfig) && /^\s*OTHER_SWIFT_FLAGS\b/m.test(readFileSync(o.previousXcconfig, "utf8")))
    return plan({ off: "the job's own XCODE_XCCONFIG_FILE sets OTHER_SWIFT_FLAGS" });
  const base = resolveBase(o.repo, null, o.env);
  if (!base) return plan({ off: "no base commit to compare with" });
  const isSource = (p: string) => p.endsWith(".swift") && !/(^|\/)Package(@swift-[\d.]+)?\.swift$/.test(p);
  const swift = changedPaths(o.repo, base.rev, false).filter((p) => isSource(p) && existsSync(join(o.repo, p)));
  if (swift.length === 0) return plan({ base: base.rev, off: "the pull request changes no Swift file" });
  const ranges = changedRanges(git(o.repo, ["diff", "-U0", "--no-renames", "--no-color", base.rev, "HEAD", "--", ...swift]) ?? "");
  const files = Object.fromEntries(swift.map((p) => [p, ranges.get(p) ?? { ranges: [], added: false }]));
  const paths = (git(o.repo, ["ls-files", "-z"]) ?? "").split("\0").filter(Boolean);
  const read = (p: string) => {
    try {
      return readFileSync(join(o.repo, p), "utf8");
    } catch {
      return null;
    }
  };
  // Packages and projects that make warnings errors themselves.
  const strict = paths.filter((p) => /(^|\/)(Package\.swift|project\.yml|project\.pbxproj)$|\.xcconfig$/.test(p) && WARNINGS_AS_ERRORS.test(read(p) ?? ""));
  const strictProject = strict.find((p) => !p.endsWith("Package.swift"));
  if (strictProject) return plan({ base: base.rev, files, off: `${strictProject} treats warnings as errors, and the timings are warnings` });
  const strictPackages = strict.map((p) => (dirname(p) === "." ? "" : dirname(p)));
  const index = targetIndex(paths, read);
  const targets = new Set<string>();
  const unmapped: Array<string> = [];
  for (const f of swift) {
    if (strictPackages.some((d) => d === "" || f.startsWith(`${d}/`))) continue;
    const ts = index.targetsOf(f);
    if (ts.length === 0) unmapped.push(f);
    for (const t of ts) targets.add(t);
  }
  if (targets.size === 0)
    return plan({ base: base.rev, files, unmapped, off: strictPackages.length ? "the changed files' packages treat warnings as errors" : "no build target found for the changed Swift files" });
  // What timing a target costs: its unchanged files, which would have come from the cache.
  const maxFiles = Math.max(0, Math.round(o.maxFiles ?? DEFAULT_MAX_FILES));
  const unchanged = new Map<string, number>();
  const changedSet = new Set(swift);
  for (const p of paths) {
    if (!isSource(p) || changedSet.has(p)) continue;
    for (const t of index.targetsOf(p)) if (targets.has(t)) unchanged.set(t, (unchanged.get(t) ?? 0) + 1);
  }
  const skipped = [...targets].filter((t) => (unchanged.get(t) ?? 0) > maxFiles).sort().map((t) => ({ target: t, files: unchanged.get(t) ?? 0 }));
  const timed = [...targets].filter((t) => (unchanged.get(t) ?? 0) <= maxFiles).sort();
  if (timed.length === 0)
    return plan({ base: base.rev, files, unmapped, skipped, off: `the changed targets hold more than ${maxFiles} unchanged Swift files, which would compile without the cache` });
  if (timed.length > MAX_TARGETS) return plan({ base: base.rev, files, off: `the pull request changes ${timed.length} targets (timing more would cost most of the cache)` });
  return plan({ base: base.rev, files, targets: timed, unmapped, skipped });
};

// TARGET_NAME as an xcconfig setting name: Xcode's :c99extidentifier turns everything else into _.
export const c99 = (name: string) => name.replace(/[^A-Za-z0-9_]/g, "_").replace(/^([0-9])/, "_$1");

// The xcconfig lines that time type-checking in the plan's targets and nowhere else. A target whose
// SWIFT_TREAT_WARNINGS_AS_ERRORS is anything but NO (or empty) resolves to an undefined setting, so
// it gets nothing.
export const xcconfigLines = (plan: TypecheckPlan): Array<string> => {
  if (plan.targets.length === 0) return [];
  const flags = `-Xfrontend -warn-long-function-bodies=${plan.thresholdMs} -Xfrontend -warn-long-expression-type-checking=${plan.thresholdMs}`;
  return [
    `WARMBUILD_TYPECHECK_FLAGS_NO = ${flags}`,
    ...[...new Set(plan.targets.map(c99))].map((t) => `WARMBUILD_TYPECHECK_TARGET_${t} = $(WARMBUILD_TYPECHECK_FLAGS_$(SWIFT_TREAT_WARNINGS_AS_ERRORS:default=NO))`),
    "OTHER_SWIFT_FLAGS = $(inherited) $(WARMBUILD_TYPECHECK_TARGET_$(TARGET_NAME:c99extidentifier))",
  ];
};

// The lines of the declaration that starts at `line`:`column` (1-based), through its closing brace;
// just that line when no body follows.
export const bodyRange = (source: string, line: number, column: number): [number, number] => {
  const text = stripSwift(source);
  const lineStarts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") lineStarts.push(i + 1);
  const at = (lineStarts[line - 1] ?? text.length) + Math.max(0, column - 1);
  const lineOf = (offset: number) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  // The body's brace: the first { after the declaration, before any ; or a blank line ends it.
  let open = -1;
  for (let i = at; i < text.length && i < at + 2000; i++) {
    const c = text[i];
    if (c === "{") {
      open = i;
      break;
    }
    if (c === ";" || c === "}" || (c === "\n" && text[i + 1] === "\n")) break;
  }
  if (open < 0) return [line, line];
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) return [line, lineOf(i)];
  }
  return [line, lineOf(text.length - 1)];
};

// Which declaration named `identifier` (by var/let/func/init/subscript) in the file the one at `line` is.
export const nthDeclaration = (source: string, name: string, line: number): number => {
  const ident = /'([^'(]+)/.exec(name)?.[1]?.trim();
  if (!ident) return 0;
  const text = stripSwift(source).split("\n").slice(0, Math.max(0, line - 1)).join("\n");
  const escaped = ident.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const decl = ident === "init" || ident === "subscript" ? new RegExp(String.raw`\b${escaped}\s*[(<]`, "g") : new RegExp(String.raw`\b(?:var|let|func|case)\s+${escaped}\b`, "g");
  return [...text.matchAll(decl)].length;
};

export const overlaps = (ranges: ReadonlyArray<readonly [number, number]>, from: number, to: number) => ranges.some(([a, b]) => a <= to && b >= from);
export const covered = (ranges: ReadonlyArray<readonly [number, number]>, from: number, to: number) => {
  for (let l = from; l <= to; l++) if (!ranges.some(([a, b]) => a <= l && l <= b)) return false;
  return true;
};
