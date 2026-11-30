import { posix } from "node:path";

// Just enough of Xcode's build setting language to evaluate Warmbuild's own settings: `$(NAME)`,
// names built from other macros (`$(A_$(B))`), and the operators the settings use (`default=`,
// `standardizepath`, `identifier`). Later levels win, as in Xcode: the target's own settings,
// then an xcconfig (XCODE_XCCONFIG_FILE), then the command line.

export type Levels = ReadonlyArray<Readonly<Record<string, string>>>;

// Xcode stops expanding a macro that refers to itself; this bounds the recursion likewise.
const MAX_DEPTH = 32;

// `KEY=value` lines (xcodebuild arguments) or `KEY = value` lines (an xcconfig) as a level.
export const settingsLevel = (lines: ReadonlyArray<string>) =>
  Object.fromEntries(
    lines
      .filter((line) => !line.startsWith("//") && line.includes("="))
      .map((line) => {
        const at = line.indexOf("=");
        return [line.slice(0, at).trim(), line.slice(at + 1).trim()];
      }),
  );

const lookup = (levels: Levels, name: string) =>
  levels.reduce<string | undefined>((found, level) => level[name] ?? found, undefined);

const applyOperator = (value: string, operator: string) => {
  if (operator === "standardizepath") return posix.normalize(value);
  if (operator === "identifier") return value.replace(/[^A-Za-z0-9_]/g, "_");
  if (operator.startsWith("default=")) return value === "" ? operator.slice(8) : value;
  throw new Error(`unknown operator ${operator}`);
};

// The offset of the `)` that closes the `$(` at `start`.
const closing = (text: string, start: number) => {
  let depth = 0;
  for (let index = start; index < text.length; index++) {
    if (text.startsWith("$(", index)) depth += 1;
    if (text[index] === ")") depth -= 1;
    if (text[index] === ")" && depth === 0) return index;
  }
  throw new Error(`unbalanced macro in ${text}`);
};

const expandReference = (levels: Levels, inner: string, depth: number): string => {
  const [name = "", ...operators] = expand(levels, inner, depth + 1).split(":");
  const raw = lookup(levels, name) ?? "";
  const value = expand(levels, raw, depth + 1);
  return operators.reduce(applyOperator, value);
};

export const expand = (levels: Levels, text: string, depth = 0): string => {
  if (depth > MAX_DEPTH) throw new Error(`macro recursion in ${text}`);
  const start = text.indexOf("$(");
  if (start === -1) return text;
  const end = closing(text, start);
  const value = expandReference(levels, text.slice(start + 2, end), depth);
  return text.slice(0, start) + value + expand(levels, text.slice(end + 1), depth);
};

export type PrefixMap = { readonly from: string; readonly to: string };

// A prefix map setting (`old=new old=new`) after expansion. Entries whose old side is empty (a
// macro that is not set) map nothing.
export const prefixMaps = (levels: Levels, setting: string): ReadonlyArray<PrefixMap> =>
  expand(levels, lookup(levels, setting) ?? "")
    .split(" ")
    .filter((entry) => entry.includes("="))
    .map((entry) => {
      const at = entry.indexOf("=");
      return { from: entry.slice(0, at), to: entry.slice(at + 1) };
    })
    .filter((map) => map.from !== "");

const underPrefix = (path: string, prefix: string) =>
  path === prefix || path.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`);

// The path the compiler puts into a cache key: the first map whose prefix covers it, as LLVM's
// prefix mapper does, or the path itself.
export const mapPath = (maps: ReadonlyArray<PrefixMap>, path: string) => {
  const map = maps.find((candidate) => underPrefix(path, candidate.from));
  return map ? map.to + path.slice(map.from.length) : path;
};
