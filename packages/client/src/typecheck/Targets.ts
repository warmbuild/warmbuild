import { dirname, posix } from "node:path";
import { parse } from "yaml";

// Which build targets compile a Swift file, by the names Xcode gives them (TARGET_NAME), read from
// the checkout without Xcode:
// - Swift packages: `Sources/<Target>/` and `Tests/<Target>/` below a Package.swift, or a target's
//   literal `path:`.
// - XcodeGen: each target's `sources:` in project.yml.
// - .xcodeproj: folders synchronized with a target (Xcode 16+), and the files a target's Sources
//   phase lists, matched by file name.
// A file found nowhere has no target: it is not timed.

export type ReadFile = (path: string) => string | null;

interface Rule {
  // A directory (ending in /) or a file, relative to the repository.
  readonly prefix: string;
  readonly target: string;
}

const join = (...parts: Array<string>) => posix.normalize(posix.join(...parts)).replace(/^\.\//, "");
const asDir = (p: string) => (p === "" || p === "." ? "" : p.endsWith("/") ? p : `${p}/`);

// The text from an opening parenthesis to its partner.
const balanced = (text: string, open: number): string => {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) return text.slice(open, i + 1);
  }
  return text.slice(open);
};

export const packageRules = (manifest: string, text: string): Array<Rule> => {
  const dir = dirname(manifest) === "." ? "" : dirname(manifest);
  const rules: Array<Rule> = [];
  const call = /\.(?:target|testTarget|executableTarget|macro)\s*\(/g;
  for (let m = call.exec(text); m; m = call.exec(text)) {
    const body = balanced(text, m.index + m[0].length - 1);
    const name = /\bname\s*:\s*"([^"]+)"/.exec(body)?.[1];
    const path = /\bpath\s*:\s*"([^"]+)"/.exec(body)?.[1];
    if (name && path) rules.push({ prefix: asDir(join(dir, path)), target: name });
  }
  return rules;
};

const packageDefault = (packageDirs: ReadonlyArray<string>, file: string): string | null => {
  const dir = packageDirs.filter((d) => d === "" || file.startsWith(`${d}/`)).sort((a, b) => b.length - a.length)[0];
  if (dir === undefined) return null;
  const rel = dir === "" ? file : file.slice(dir.length + 1);
  return /^(?:Sources|Tests)\/([^/]+)\//.exec(rel)?.[1] ?? null;
};

export const xcodegenRules = (manifest: string, text: string): Array<Rule> => {
  let spec: unknown;
  try {
    spec = parse(text);
  } catch {
    return [];
  }
  const targets = (spec as { targets?: unknown } | null)?.targets;
  if (!targets || typeof targets !== "object") return [];
  const dir = dirname(manifest) === "." ? "" : dirname(manifest);
  const rules: Array<Rule> = [];
  for (const [name, t] of Object.entries(targets as Record<string, { sources?: unknown } | null>)) {
    const sources = t?.sources;
    const list = Array.isArray(sources) ? sources : sources === undefined ? [] : [sources];
    for (const s of list) {
      const path = typeof s === "string" ? s : s && typeof s === "object" ? (s as { path?: unknown }).path : undefined;
      if (typeof path !== "string") continue;
      const full = join(dir, path);
      rules.push({ prefix: full.endsWith(".swift") ? full : asDir(full), target: name });
    }
  }
  return rules;
};

// Objects of a project.pbxproj (old-style plist): id → its fields as raw text.
const pbxObjects = (text: string): Map<string, string> => {
  const out = new Map<string, string>();
  const re = /^\s*([0-9A-Fa-f]{24})(?: \/\*[^*]*\*\/)? = \{/gm;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    let depth = 0;
    let i = m.index + m[0].length - 1;
    for (; i < text.length; i++) {
      if (text[i] === "{") depth++;
      else if (text[i] === "}" && --depth === 0) break;
    }
    out.set(m[1]!, text.slice(m.index + m[0].length, i));
  }
  return out;
};
const field = (obj: string, name: string) => new RegExp(String.raw`\b${name} = ("(?:[^"\\]|\\.)*"|[^;]+);`).exec(obj)?.[1]?.replace(/^"|"$/g, "");
const ids = (obj: string, name: string) => {
  const list = new RegExp(String.raw`\b${name} = \(([^)]*)\)`).exec(obj)?.[1] ?? "";
  return [...list.matchAll(/([0-9A-Fa-f]{24})/g)].map((m) => m[1]!);
};

export const pbxprojRules = (manifest: string, text: string): { readonly rules: Array<Rule>; readonly byName: Map<string, Set<string>> } => {
  const projectDir = dirname(dirname(manifest)) === "." ? "" : dirname(dirname(manifest));
  const objects = pbxObjects(text);
  const rules: Array<Rule> = [];
  const byName = new Map<string, Set<string>>();
  for (const obj of objects.values()) {
    if (!/\bisa = PBXNativeTarget;/.test(obj)) continue;
    const target = field(obj, "name");
    if (!target) continue;
    for (const g of ids(obj, "fileSystemSynchronizedGroups")) {
      const path = field(objects.get(g) ?? "", "path");
      if (path) rules.push({ prefix: asDir(join(projectDir, path)), target });
    }
    for (const phase of ids(obj, "buildPhases")) {
      const p = objects.get(phase) ?? "";
      if (!/\bisa = PBXSourcesBuildPhase;/.test(p)) continue;
      for (const bf of ids(p, "files")) {
        const ref = field(objects.get(bf) ?? "", "fileRef");
        const refObj = ref ? objects.get(ref.trim().slice(0, 24)) : undefined;
        const path = refObj ? (field(refObj, "path") ?? field(refObj, "name")) : undefined;
        if (!path?.endsWith(".swift")) continue;
        const base = posix.basename(path);
        const set = byName.get(base) ?? new Set();
        set.add(target);
        byName.set(base, set);
      }
    }
  }
  return { rules, byName };
};

export interface TargetIndex {
  readonly targetsOf: (file: string) => Array<string>;
}

// `paths`: the repository's files, relative to its root.
export const targetIndex = (paths: ReadonlyArray<string>, read: ReadFile): TargetIndex => {
  const rules: Array<Rule> = [];
  const byName = new Map<string, Set<string>>();
  const packageDirs: Array<string> = [];
  for (const p of paths) {
    if (/(^|\/)(\.build|DerivedData|Pods|Carthage|SourcePackages|node_modules)\//.test(p)) continue;
    if (/(^|\/)Package\.swift$/.test(p)) {
      packageDirs.push(dirname(p) === "." ? "" : dirname(p));
      const text = read(p);
      if (text) rules.push(...packageRules(p, text));
    } else if (/(^|\/)project\.yml$/.test(p)) {
      const text = read(p);
      if (text) rules.push(...xcodegenRules(p, text));
    } else if (/\.xcodeproj\/project\.pbxproj$/.test(p)) {
      const text = read(p);
      if (!text) continue;
      const found = pbxprojRules(p, text);
      rules.push(...found.rules);
      for (const [name, targets] of found.byName) for (const t of targets) byName.set(name, (byName.get(name) ?? new Set()).add(t));
    }
  }
  return {
    targetsOf: (file) => {
      const out = new Set<string>();
      for (const r of rules) if (r.prefix === "" || (r.prefix.endsWith("/") ? file.startsWith(r.prefix) : file === r.prefix)) out.add(r.target);
      const fromPackage = packageDefault(packageDirs, file);
      if (fromPackage) out.add(fromPackage);
      for (const t of byName.get(posix.basename(file)) ?? []) out.add(t);
      return [...out].sort();
    },
  };
};
