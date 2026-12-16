import { dirname } from "node:path";
import { Array as Arr } from "effect";
import { namedByProjects } from "./files.ts";
import type { Tree } from "../select.ts";

const ROOT_MARKERS = [
  /(^|\/)Package\.swift$/,
  /(^|\/)project\.yml$/,
  /(^|\/)Project\.swift$/,
  /\.xcodeproj\/project\.pbxproj$/,
];

const PBXPROJ = /\.xcodeproj\/project\.pbxproj$/;

export const matchesAny = (patterns: ReadonlyArray<RegExp>, path: string) =>
  patterns.some((pattern) => pattern.test(path));

export const directoryOf = (path: string) => (dirname(path) === "." ? "" : dirname(path));

const rootOf = (marker: string) =>
  directoryOf(marker.endsWith("project.pbxproj") ? dirname(marker) : marker);

export const projectRoots = (paths: ReadonlyArray<string>): Array<string> => {
  const markers = paths.filter((path) => matchesAny(ROOT_MARKERS, path));
  return Arr.dedupe(markers.map(rootOf)).sort();
};

export const isUnder = (root: string, path: string) => root === "" || path.startsWith(`${root}/`);

export const underRoot = (roots: ReadonlyArray<string>, path: string) =>
  roots.some((root) => isUnder(root, path));

export const nearestRoot = (roots: ReadonlyArray<string>, path: string) =>
  roots.filter((root) => isUnder(root, path)).sort((a, b) => b.length - a.length)[0];

const isDefined = <A>(value: A | undefined): value is A => value !== undefined;

const xcodeprojTexts = (base: Tree, head: Tree, root: string): Array<string> | null => {
  const markers = Arr.dedupe([...base.paths, ...head.paths]).filter(
    (path) => matchesAny(ROOT_MARKERS, path) && rootOf(path) === root,
  );
  if (markers.length === 0 || !markers.every((path) => PBXPROJ.test(path))) return null;
  const texts = markers.map((path) =>
    [base.manifests?.get(path), head.manifests?.get(path)].filter(isDefined),
  );
  if (texts.some((versions) => versions.length === 0)) return null;
  return texts.flat();
};

export const projectInput =
  (base: Tree, head: Tree, roots: ReadonlyArray<string>) => (path: string) => {
    if (path.endsWith(".swift")) return true;
    const root = nearestRoot(roots, path);
    if (root === undefined) return true;
    const texts = xcodeprojTexts(base, head, root);
    return texts === null || namedByProjects(root, path, texts);
  };
