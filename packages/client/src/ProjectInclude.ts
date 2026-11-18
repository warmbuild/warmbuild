import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { parse as parseYaml } from "yaml";
import { INSTALLED_SETTING } from "./Dev.ts";

// One committed line in a project's own xcconfig brings the cache to that project's own targets without
// XCODE_XCCONFIG_FILE (not to Swift package targets: packageDependencies):
//
//   #include? "warmbuild.local.xcconfig"
//
// Xcode reads an xcconfig `#include` path literally (relative to the including file), so a path in
// the home directory cannot be named there for every developer. Instead `warmbuild start` and the
// daemon write `warmbuild.local.xcconfig` beside each including file in every linked worktree; it
// includes this Mac's ~/.warmbuild/warmbuild.xcconfig by its absolute path, and git ignores it
// (.git/info/exclude). Both includes are optional (`#include?`), so a Mac without Warmbuild, a
// fresh clone, or a removed ~/.warmbuild builds exactly as before.

export const LOCAL_NAME = "warmbuild.local.xcconfig";
export const INCLUDE_LINE = `#include? "${LOCAL_NAME}"`;
const INCLUDE_BLOCK = `\n// Warmbuild compilation cache, on Macs that run it (warmbuild start writes ${LOCAL_NAME}; elsewhere nothing changes).\n${INCLUDE_LINE}\n`;
// The file created for an XcodeGen project that has no xcconfig of its own.
export const CREATED_NAME = "Warmbuild.xcconfig";

const SKIP = new Set([".git", "node_modules", "DerivedData", ".build", "build", "Pods", "Carthage", ".swiftpm", ".worktrees", ".claude", ".herdr"]);

const git = (dir: string, args: ReadonlyArray<string>) => {
  const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10_000, maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : undefined;
};

const tracked = (checkout: string, patterns: ReadonlyArray<string>) =>
  // Also files not committed yet (a Warmbuild.xcconfig just created), not ignored ones.
  (git(checkout, ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...patterns]) ?? "")
    .split("\0")
    .filter((rel) => rel && !rel.split("/").some((part) => SKIP.has(part)));

const read = (path: string) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};

export const includesWarmbuild = (text: string | undefined) => text !== undefined && /^\s*#include\??\s*"([^"]*\/)?warmbuild\.local\.xcconfig"/m.test(text);

// How one project gets the line.
export type Plan =
  // These xcconfigs (relative to the checkout) are the project's base configurations; each gets the line.
  | { readonly kind: "xcconfigs"; readonly project: string; readonly files: ReadonlyArray<string>; readonly missing: ReadonlyArray<string> }
  // An XcodeGen project without project-level configFiles: create Warmbuild.xcconfig beside
  // project.yml and name it there for these configurations.
  | { readonly kind: "xcodegen-create"; readonly project: string; readonly file: string; readonly configs: ReadonlyArray<string> }
  // A plain .xcodeproj without a base xcconfig: done by hand in Xcode.
  | { readonly kind: "manual"; readonly project: string; readonly reason: string };

const configNames = (spec: Record<string, unknown>) => {
  const configs = spec.configs;
  if (configs && typeof configs === "object" && !Array.isArray(configs)) {
    const names = Object.keys(configs);
    if (names.length) return names;
  }
  return ["Debug", "Release"];
};

const xcodegenPlan = (checkout: string, rel: string): Plan => {
  const dir = posix.dirname(rel);
  const at = (p: string) => posix.normalize(dir === "." ? p : `${dir}/${p}`);
  let spec: Record<string, unknown>;
  try {
    const parsed = parseYaml(read(join(checkout, rel)) ?? "") as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { kind: "manual", project: rel, reason: "project.yml is not a mapping" };
    spec = parsed as Record<string, unknown>;
  } catch {
    return { kind: "manual", project: rel, reason: "project.yml does not parse" };
  }
  const configFiles = spec.configFiles;
  if (configFiles && typeof configFiles === "object" && !Array.isArray(configFiles)) {
    const files = [...new Set(Object.values(configFiles).filter((v): v is string => typeof v === "string").map(at))]
      // Only files inside the checkout: a project.yml must not get another file of the user's rewritten.
      .filter((f) => !posix.isAbsolute(f) && f !== ".." && !f.startsWith("../"));
    if (files.length) {
      const missing = files.filter((f) => !includesWarmbuild(read(join(checkout, f))));
      return { kind: "xcconfigs", project: rel, files, missing };
    }
  }
  const created = at(CREATED_NAME);
  if (includesWarmbuild(read(join(checkout, created)))) return { kind: "xcconfigs", project: rel, files: [created], missing: [] };
  return { kind: "xcodegen-create", project: rel, file: created, configs: configNames(spec) };
};

// The body of one object in a project.pbxproj (`ID … = { … };`), braces balanced.
const objectBody = (text: string, id: string) => {
  const start = new RegExp(`\\n\\s*${id}(?: /\\*[^*]*\\*/)? = \\{`).exec(text);
  if (!start) return undefined;
  let depth = 0;
  for (let i = start.index + start[0].length - 1; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) return text.slice(start.index + start[0].length, i);
  }
  return undefined;
};
const field = (body: string | undefined, name: string) => (body ? new RegExp(`\\b${name} = ("(?:[^"\\\\]|\\\\.)*"|[^;]+);`).exec(body)?.[1]?.replace(/^"|"$/g, "") : undefined);

// The xcconfigs a plain project's own build configurations are based on, found among the tracked
// files by the path the project records.
const pbxprojPlan = (checkout: string, rel: string, xcconfigs: ReadonlyArray<string>): Plan => {
  const text = read(join(checkout, rel)) ?? "";
  const projectId = /\n\s*([0-9A-F]{24})(?: \/\*[^*]*\*\/)? = \{\s*isa = PBXProject;/.exec(text)?.[1];
  const list = field(objectBody(text, projectId ?? "-"), "buildConfigurationList");
  const ids = (/buildConfigurations = \(([^)]*)\)/.exec(objectBody(text, list?.trim().split(" ")[0] ?? "-") ?? "")?.[1] ?? "").match(/[0-9A-F]{24}/g) ?? [];
  const projectDir = posix.dirname(posix.dirname(rel));
  const files = new Set<string>();
  let unbased = 0;
  for (const id of ids) {
    const ref = field(objectBody(text, id), "baseConfigurationReference")?.trim().split(" ")[0];
    const path = ref ? field(objectBody(text, ref), "path") : undefined;
    if (!path) {
      unbased++;
      continue;
    }
    // Group paths are not resolved: the tracked xcconfig below the project whose path ends with it.
    const name = path.replace(/^\.\//, "");
    const found = xcconfigs.filter((x) => (projectDir === "." || x.startsWith(`${projectDir}/`)) && (x === name || x.endsWith(`/${name}`)));
    if (found.length === 1) files.add(found[0]!);
    else unbased++;
  }
  if (files.size === 0 || unbased > 0)
    return {
      kind: "manual",
      project: rel,
      reason: files.size === 0 ? "its configurations have no base xcconfig" : "some of its configurations have no base xcconfig this could find",
    };
  const list2 = [...files];
  return { kind: "xcconfigs", project: rel, files: list2, missing: list2.filter((f) => !includesWarmbuild(read(join(checkout, f)))) };
};

// What the include cannot reach. Xcode builds a Swift package's targets (local or remote) in a
// project of their own, which never reads the app project's base xcconfig: they use the cache only
// through XCODE_XCCONFIG_FILE (or command-line settings). The names of the packages the checkout's
// projects build from: XcodeGen `packages:`, package references in a project file, and tracked
// Package.swift manifests.
export const packageDependencies = (checkout: string): Array<string> => {
  const names = new Set<string>();
  for (const rel of tracked(checkout, ["*project.yml", "*.xcodeproj/project.pbxproj", "*Package.swift"])) {
    const text = read(join(checkout, rel)) ?? "";
    if (posix.basename(rel) === "project.yml") {
      try {
        const spec = parseYaml(text) as { packages?: unknown } | null;
        if (spec && typeof spec.packages === "object" && spec.packages && !Array.isArray(spec.packages)) for (const n of Object.keys(spec.packages)) names.add(n);
      } catch {
        // Not a spec this can read.
      }
    } else if (rel.endsWith("project.pbxproj")) {
      for (const m of text.matchAll(/isa = (?:XCLocalSwiftPackageReference|XCRemoteSwiftPackageReference);[^}]*?(?:relativePath|repositoryURL) = "?([^";]+)"?;/g))
        names.add(posix.basename(m[1]!.replace(/\.git$/, "").replace(/\/$/, "")));
    } else {
      names.add(/Package\s*\(\s*name\s*:\s*"([^"]+)"/.exec(text)?.[1] ?? (posix.dirname(rel) === "." ? "Package.swift" : posix.basename(posix.dirname(rel))));
    }
  }
  return [...names].sort();
};

// Build settings set in a project or its targets win over the project's base xcconfig, so these
// names, set there, replace what the include sets (XCODE_XCCONFIG_FILE wins over them instead).
const CACHE_SETTING = /^\s*"?(COMPILATION_CACHE_[A-Z_]+|(?:SWIFT|CLANG)_[A-Z_]*PREFIX_MAPPINGS?|CLANG_MODULES_BUILD_SESSION_FILE)"?\s*[:=]/gm;
export interface Override {
  readonly file: string;
  readonly names: ReadonlyArray<string>;
}
export const cacheOverrides = (checkout: string): Array<Override> =>
  tracked(checkout, ["*project.yml", "*.xcodeproj/project.pbxproj"]).flatMap((rel) => {
    const names = [...new Set([...(read(join(checkout, rel)) ?? "").matchAll(CACHE_SETTING)].map((m) => m[1]!))].sort();
    return names.length ? [{ file: rel, names }] : [];
  });
// Overrides that keep caching through the server working: another on-disk folder, or a switch
// that stays on. Anything else (the plugin, the socket, the prefix maps) costs hits.
const HARMLESS = new Set(["COMPILATION_CACHE_CAS_PATH", "COMPILATION_CACHE_ENABLE_CACHING"]);
export const harmfulOverrides = (overrides: ReadonlyArray<Override>) =>
  overrides.flatMap((o) => {
    const names = o.names.filter((n) => !HARMLESS.has(n));
    return names.length ? [{ file: o.file, names }] : [];
  });

// The checkout's Xcode projects: XcodeGen specs and project files, tracked or new, not ignored.
export const projectFiles = (checkout: string) => tracked(checkout, ["*project.yml", "*.xcodeproj/project.pbxproj"]);

// One plan per Xcode project of the checkout: XcodeGen's project.yml, or a tracked .xcodeproj that
// no project.yml generates. Swift packages have no xcconfig (packageDependencies).
export const includePlans = (checkout: string): Array<Plan> => {
  const files = tracked(checkout, ["*project.yml", "*.xcodeproj/project.pbxproj", "*.xcconfig"]);
  const xcconfigs = files.filter((f) => f.endsWith(".xcconfig"));
  const ymls = files.filter((f) => posix.basename(f) === "project.yml");
  const plans: Array<Plan> = ymls.map((y) => xcodegenPlan(checkout, y));
  const generated = new Set(ymls.map((y) => posix.dirname(y)));
  for (const p of files.filter((f) => f.endsWith(".xcodeproj/project.pbxproj"))) {
    if (generated.has(posix.dirname(posix.dirname(p)))) continue;
    plans.push(pbxprojPlan(checkout, p, xcconfigs));
  }
  return plans;
};

export const planDone = (p: Plan) => p.kind === "xcconfigs" && p.missing.length === 0;

const writeAtomic = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, text);
  renameSync(temp, path);
};

// Adds the line; returns the files changed (relative to the checkout).
export const applyPlans = (checkout: string, plans: ReadonlyArray<Plan>): Array<string> => {
  const changed: Array<string> = [];
  for (const p of plans) {
    if (p.kind === "xcconfigs") {
      for (const f of p.missing) {
        const text = read(join(checkout, f)) ?? "";
        writeAtomic(join(checkout, f), `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}${INCLUDE_BLOCK}`);
        changed.push(f);
      }
    } else if (p.kind === "xcodegen-create") {
      writeAtomic(
        join(checkout, p.file),
        `// The project's base configuration (project.yml configFiles).\n${INCLUDE_BLOCK}`,
      );
      // Appended as text so the rest of project.yml keeps its formatting and comments.
      const yml = join(checkout, p.project);
      const text = read(yml) ?? "";
      const block = `configFiles:\n${p.configs.map((c) => `  ${/^[A-Za-z0-9_ -]+$/.test(c) ? c : JSON.stringify(c)}: ${CREATED_NAME}`).join("\n")}\n`;
      writeAtomic(yml, `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}${block}`);
      changed.push(p.file, p.project);
    }
  }
  return changed;
};

export const localText = (xcconfig: string) =>
  `// Written by warmbuild on this Mac (git ignores it): the cache settings, while Warmbuild runs.\n#include? "${xcconfig}"\n${INSTALLED_SETTING}\n`;

// Keeps git from listing the local files, in every worktree of the repository.
const ignoreLocal = (checkout: string) => {
  const common = git(checkout, ["rev-parse", "--path-format=absolute", "--git-common-dir"])?.trim();
  if (!common) return;
  const exclude = join(common, "info", "exclude");
  const text = read(exclude) ?? "";
  if (text.split("\n").some((l) => l.trim() === LOCAL_NAME || l.trim() === `/${LOCAL_NAME}` || l.trim() === `**/${LOCAL_NAME}`)) return;
  mkdirSync(dirname(exclude), { recursive: true });
  appendFileSync(exclude, `${text === "" || text.endsWith("\n") ? "" : "\n"}# Warmbuild's per-Mac include\n${LOCAL_NAME}\n`);
};

// Writes warmbuild.local.xcconfig beside every xcconfig of the checkout that includes it. Returns
// the including files (relative to the checkout).
export const syncLocalIncludes = (checkout: string, xcconfig: string): Array<string> => {
  const including = tracked(checkout, ["*.xcconfig"]).filter((f) => includesWarmbuild(read(join(checkout, f))));
  if (including.length === 0) return [];
  ignoreLocal(checkout);
  const text = localText(xcconfig);
  for (const f of including) {
    const local = join(checkout, posix.dirname(f), LOCAL_NAME);
    if (read(local) !== text) writeAtomic(local, text);
  }
  return including;
};

// Per worktree, at most every `maxAgeMs`: the daemon calls it on every scan.
export type IncludeScans = Map<string, number>;
export const syncLinkedIncludes = (worktrees: ReadonlyArray<string>, xcconfig: string, scans: IncludeScans, now = Date.now(), maxAgeMs = 5 * 60_000) => {
  for (const w of worktrees) {
    const at = scans.get(w);
    if (at !== undefined && now - at < maxAgeMs) continue;
    scans.set(w, now);
    if (existsSync(w)) syncLocalIncludes(w, xcconfig);
  }
  for (const w of scans.keys()) if (!worktrees.includes(w)) scans.delete(w);
};

export interface IncludeState {
  // Every project of the checkout and how it gets the line.
  readonly plans: ReadonlyArray<Plan>;
  // Projects the line can be added to automatically, not done yet.
  readonly todo: ReadonlyArray<Plan>;
  // Plain projects without a base xcconfig: by hand in Xcode.
  readonly manual: ReadonlyArray<Plan>;
  // Files changed by this call (with `add`), relative to the checkout.
  readonly changed: ReadonlyArray<string>;
  // The xcconfigs that include warmbuild.local.xcconfig now (each has its local file).
  readonly including: ReadonlyArray<string>;
  // Swift packages the projects build from: the include does not reach their targets.
  readonly packages: ReadonlyArray<string>;
  // Project or target settings that win over the include.
  readonly overrides: ReadonlyArray<Override>;
}

// The one entry point for the project's include line: finds how each project of `checkout` gets it,
// adds it when `add` is set, and writes the per-Mac warmbuild.local.xcconfig (pointing at
// `xcconfig`) beside every including file. Anything that needs the line (start, doctor, other
// setup steps) calls this.
export const ensureProjectInclude = (checkout: string, xcconfig: string, options: { readonly add: boolean }): IncludeState => {
  let plans = includePlans(checkout);
  let todo = plans.filter((p) => !planDone(p) && p.kind !== "manual");
  let changed: Array<string> = [];
  if (options.add && todo.length) {
    changed = applyPlans(checkout, todo);
    plans = includePlans(checkout);
    todo = plans.filter((p) => !planDone(p) && p.kind !== "manual");
  }
  const manual = plans.filter((p) => p.kind === "manual");
  return { plans, todo, manual, changed, including: syncLocalIncludes(checkout, xcconfig), packages: packageDependencies(checkout), overrides: cacheOverrides(checkout) };
};

// One line on what the include covers, for start, init and doctor.
export const packagesNote = (packages: ReadonlyArray<string>, xcconfig: string) =>
  `Swift packages (${packages.length > 6 ? `${packages.slice(0, 6).join(", ")} and ${packages.length - 6} more` : packages.join(", ")}) build in projects of their own, which never read the project's xcconfig: their targets use the cache only with XCODE_XCCONFIG_FILE="${xcconfig}".`;

export const describePlan = (p: Plan) =>
  p.kind === "xcconfigs" ? p.missing.join(", ") : p.kind === "xcodegen-create" ? `${p.file} (new) and configFiles in ${p.project}` : p.project;
