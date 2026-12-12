import { dirname, posix } from "node:path";
import { parse } from "yaml";
import type { ReadFile } from "@warmbuild/core/checkout-files";

// Which build targets compile a Swift file, by the names Xcode gives them (TARGET_NAME), read from
// the checkout without Xcode:
// - Swift packages: `Sources/<Target>/` and `Tests/<Target>/` below a Package.swift, or a target's
//   literal `path:`.
// - XcodeGen: each target's `sources:` in project.yml.
// - .xcodeproj: folders synchronized with a target (Xcode 16+), and the files a target's Sources
//   phase lists, matched by file name.
// A file found nowhere has no target: it is not timed.

export type { ReadFile } from "@warmbuild/core/checkout-files";

interface Rule {
  // A directory (ending in /) or a file, relative to the repository.
  readonly prefix: string;
  readonly target: string;
}

const join = (...parts: Array<string>) =>
  posix.normalize(posix.join(...parts)).replace(/^\.\//, "");

const asDir = (path: string) => {
  if (path === "" || path === ".") return "";
  return path.endsWith("/") ? path : `${path}/`;
};

const directoryOf = (path: string) => (dirname(path) === "." ? "" : dirname(path));

// The index of the bracket that closes the one at `open` (`(`/`)` or `{`/`}`), or the text's
// length when it does not close.
const closingIndex = (text: string, open: number, opening: string, closing: string) => {
  let depth = 0;
  for (let at = open; at < text.length; at++) {
    if (text[at] === opening) depth += 1;
    if (text[at] !== closing) continue;
    depth -= 1;
    if (depth === 0) return at;
  }
  return text.length;
};

// The text from an opening parenthesis to its partner.
const balanced = (text: string, open: number): string =>
  text.slice(open, closingIndex(text, open, "(", ")") + 1);

const TARGET_CALL = /\.(?:target|testTarget|executableTarget|macro)\s*\(/g;

export const packageRules = (manifest: string, text: string): Array<Rule> => {
  const dir = directoryOf(manifest);
  const rules: Array<Rule> = [];
  for (const call of text.matchAll(TARGET_CALL)) {
    const body = balanced(text, call.index + call[0].length - 1);
    const name = /\bname\s*:\s*"([^"]+)"/.exec(body)?.[1];
    const path = /\bpath\s*:\s*"([^"]+)"/.exec(body)?.[1];
    if (name && path) rules.push({ prefix: asDir(join(dir, path)), target: name });
  }
  return rules;
};

const isUnder = (dir: string, file: string) => dir === "" || file.startsWith(`${dir}/`);

// A package's conventional target directories: Sources/<Target>/ and Tests/<Target>/.
const packageDefault = (packageDirs: ReadonlyArray<string>, file: string): string | null => {
  const containing = packageDirs.filter((candidate) => isUnder(candidate, file));
  const dir = containing.sort((a, b) => b.length - a.length)[0];
  if (dir === undefined) return null;
  const rel = dir === "" ? file : file.slice(dir.length + 1);
  return /^(?:Sources|Tests)\/([^/]+)\//.exec(rel)?.[1] ?? null;
};

const parseYaml = (text: string): unknown => {
  try {
    return parse(text);
  } catch {
    return undefined;
  }
};

// `sources:` is one entry or a list; an entry is a path or `{ path: … }`.
const sourceEntries = (sources: unknown): Array<unknown> => {
  if (Array.isArray(sources)) return sources;
  return sources === undefined ? [] : [sources];
};

const sourcePath = (entry: unknown) => {
  if (typeof entry === "string") return entry;
  if (entry && typeof entry === "object") return (entry as { path?: unknown }).path;
  return undefined;
};

export const xcodegenRules = (manifest: string, text: string): Array<Rule> => {
  const targets = (parseYaml(text) as { targets?: unknown } | null | undefined)?.targets;
  if (!targets || typeof targets !== "object") return [];
  const dir = directoryOf(manifest);
  const rules: Array<Rule> = [];
  const entries = Object.entries(targets as Record<string, { sources?: unknown } | null>);
  for (const [name, target] of entries) {
    for (const entry of sourceEntries(target?.sources)) {
      const path = sourcePath(entry);
      if (typeof path !== "string") continue;
      const full = join(dir, path);
      rules.push({ prefix: full.endsWith(".swift") ? full : asDir(full), target: name });
    }
  }
  return rules;
};

// Objects of a project.pbxproj (old-style plist): id → its fields as raw text.
const PBX_OBJECT = /^\s*([0-9A-Fa-f]{24})(?: \/\*[^*]*\*\/)? = \{/gm;

const pbxObjects = (text: string): Map<string, string> => {
  const objects = new Map<string, string>();
  for (const match of text.matchAll(PBX_OBJECT)) {
    const bodyStart = match.index + match[0].length;
    const bodyEnd = closingIndex(text, bodyStart - 1, "{", "}");
    objects.set(match[1]!, text.slice(bodyStart, bodyEnd));
  }
  return objects;
};

// A field's value, unquoted: `name = "My App";` or `name = App;`.
const field = (object: string, name: string) => {
  const value = new RegExp(String.raw`\b${name} = ("(?:[^"\\]|\\.)*"|[^;]+);`).exec(object)?.[1];
  return value?.replace(/^"|"$/g, "");
};

// The object ids a list field holds: `files = ( ID /* … */, ID, );`.
const ids = (object: string, name: string) => {
  const list = new RegExp(String.raw`\b${name} = \(([^)]*)\)`).exec(object)?.[1] ?? "";
  return [...list.matchAll(/([0-9A-Fa-f]{24})/g)].map((match) => match[1]!);
};

type TargetsByFileName = Map<string, Set<string>>;

const addTarget = (byName: TargetsByFileName, fileName: string, target: string) => {
  const targets = byName.get(fileName) ?? new Set<string>();
  targets.add(target);
  byName.set(fileName, targets);
};

const NATIVE_TARGET = /\bisa = PBXNativeTarget;/;
const SOURCES_PHASE = /\bisa = PBXSourcesBuildPhase;/;
const PBX_ID_LENGTH = 24;

// The Swift file names a target's Sources phases list.
const sourcesPhaseFiles = (objects: ReadonlyMap<string, string>, target: string) =>
  ids(target, "buildPhases")
    .map((phase) => objects.get(phase) ?? "")
    .filter((phase) => SOURCES_PHASE.test(phase))
    .flatMap((phase) => ids(phase, "files"))
    .flatMap((buildFile) => {
      const reference = field(objects.get(buildFile) ?? "", "fileRef");
      const file = reference ? objects.get(reference.trim().slice(0, PBX_ID_LENGTH)) : undefined;
      const path = file ? (field(file, "path") ?? field(file, "name")) : undefined;
      return path?.endsWith(".swift") ? [posix.basename(path)] : [];
    });

export const pbxprojRules = (
  manifest: string,
  text: string,
): { readonly rules: Array<Rule>; readonly byName: TargetsByFileName } => {
  // The project's directory: the one holding the .xcodeproj.
  const projectDir = directoryOf(dirname(manifest));
  const objects = pbxObjects(text);
  const rules: Array<Rule> = [];
  const byName: TargetsByFileName = new Map();
  for (const object of objects.values()) {
    if (!NATIVE_TARGET.test(object)) continue;
    const target = field(object, "name");
    if (!target) continue;
    for (const group of ids(object, "fileSystemSynchronizedGroups")) {
      const path = field(objects.get(group) ?? "", "path");
      if (path) rules.push({ prefix: asDir(join(projectDir, path)), target });
    }
    for (const fileName of sourcesPhaseFiles(objects, object)) addTarget(byName, fileName, target);
  }
  return { rules, byName };
};

export interface TargetIndex {
  readonly targetsOf: (file: string) => Array<string>;
}

const NOT_OWN_SOURCES = /(^|\/)(\.build|DerivedData|Pods|Carthage|SourcePackages|node_modules)\//;
const PACKAGE_MANIFEST = /(^|\/)Package\.swift$/;
const XCODEGEN_SPEC = /(^|\/)project\.yml$/;
const XCODE_PROJECT = /\.xcodeproj\/project\.pbxproj$/;

const ruleMatches = (rule: Rule, file: string) => {
  if (rule.prefix === "") return true;
  return rule.prefix.endsWith("/") ? file.startsWith(rule.prefix) : file === rule.prefix;
};

interface Index {
  readonly rules: Array<Rule>;
  readonly byName: TargetsByFileName;
  readonly packageDirs: Array<string>;
}

// Adds what one manifest says to the index.
const addManifest = (index: Index, path: string, read: ReadFile) => {
  if (PACKAGE_MANIFEST.test(path)) {
    index.packageDirs.push(directoryOf(path));
    const text = read(path);
    if (text) index.rules.push(...packageRules(path, text));
    return;
  }
  if (XCODEGEN_SPEC.test(path)) {
    const text = read(path);
    if (text) index.rules.push(...xcodegenRules(path, text));
    return;
  }
  if (!XCODE_PROJECT.test(path)) return;
  const text = read(path);
  if (!text) return;
  const found = pbxprojRules(path, text);
  index.rules.push(...found.rules);
  for (const [fileName, targets] of found.byName) {
    for (const target of targets) addTarget(index.byName, fileName, target);
  }
};

// `paths`: the repository's files, relative to its root.
export const targetIndex = (paths: ReadonlyArray<string>, read: ReadFile): TargetIndex => {
  const index: Index = { rules: [], byName: new Map(), packageDirs: [] };
  for (const path of paths.filter((candidate) => !NOT_OWN_SOURCES.test(candidate))) {
    addManifest(index, path, read);
  }
  return {
    targetsOf: (file) => {
      const targets = new Set<string>();
      for (const rule of index.rules.filter((candidate) => ruleMatches(candidate, file))) {
        targets.add(rule.target);
      }
      const fromPackage = packageDefault(index.packageDirs, file);
      if (fromPackage) targets.add(fromPackage);
      for (const target of index.byName.get(posix.basename(file)) ?? []) targets.add(target);
      return [...targets].sort();
    },
  };
};
