import { dirname } from "node:path";
import { Array as Arr } from "effect";
import { namedByProjects } from "./files.ts";
import type { Tree } from "../select.ts";
import { testDirOf } from "../test-targets.ts";

export const PACKAGE_MANIFEST = /(^|\/)Package\.swift$/;

const ROOT_MARKERS = [
  PACKAGE_MANIFEST,
  /(^|\/)project\.yml$/,
  /(^|\/)Project\.swift$/,
  /\.xcodeproj\/project\.pbxproj$/,
];

const READABLE_MARKERS = [
  PACKAGE_MANIFEST,
  /(^|\/)project\.yml$/,
  /\.xcodeproj\/project\.pbxproj$/,
];

const XCODEGEN_INCLUDE = /^include:/m;

// SwiftPM builds these without the manifest naming them.
const SWIFTPM_DEFAULT_DIRECTORIES = " Sources Tests Plugins ";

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

const projectTexts = (base: Tree, head: Tree, root: string): Array<string> | null => {
  const markers = Arr.dedupe([...base.paths, ...head.paths]).filter(
    (path) => matchesAny(ROOT_MARKERS, path) && rootOf(path) === root,
  );
  if (markers.length === 0 || !markers.every((path) => matchesAny(READABLE_MARKERS, path))) {
    return null;
  }
  const texts = markers.map((path) =>
    [base.manifests?.get(path), head.manifests?.get(path)].filter(isDefined),
  );
  if (texts.some((versions) => versions.length === 0)) return null;
  const manifestTexts = texts.flat();
  if (manifestTexts.some((text) => XCODEGEN_INCLUDE.test(text))) return null;
  const hasPackage = markers.some((path) => PACKAGE_MANIFEST.test(path));
  return hasPackage ? [...manifestTexts, SWIFTPM_DEFAULT_DIRECTORIES] : manifestTexts;
};

export const projectInput = (
  base: Tree,
  head: Tree,
  roots: ReadonlyArray<string>,
  targets: ReadonlyMap<string, string>,
) => {
  const textsByRoot = new Map<string, Array<string> | null>();
  const textsOf = (root: string) => {
    if (!textsByRoot.has(root)) textsByRoot.set(root, projectTexts(base, head, root));
    return textsByRoot.get(root)!;
  };
  return (path: string) => {
    if (path.endsWith(".swift")) return true;
    if (testDirOf(path, targets) !== null) return true;
    const root = nearestRoot(roots, path);
    if (root === undefined) return true;
    const texts = textsOf(root);
    return texts === null || namedByProjects(root, path, texts);
  };
};
