import { posix } from "node:path";
import { Array as Arr } from "effect";
import { names, xcodeprojRoot } from "./files.ts";
import { directoryOf, nearestRoot, projectRoots } from "./roots.ts";
import { type ProjectChange, withDependents } from "./xcode-gen.ts";
import type { Options, Tree } from "../select.ts";
import { targetOf } from "../test-targets.ts";

export const PACKAGE_MANIFEST = /(^|\/)Package\.swift$/;

const PACKAGE_CALL = ".package(";
const BLOCK_COMMENT = /\/\*[\s\S]*?\*\//g;
const LINE_COMMENT = /^\s*\/\/.*$/gm;
const LOCAL_PATH = /\bpath:\s*"([^"]+)"/;
const REMOTE_SOURCE = /\b(?:url|id):/;
const XCODE_PROJECT = /(^|\/)project\.yml$|\.xcodeproj\/project\.pbxproj$/;
const PBXPROJ = /\.xcodeproj\/project\.pbxproj$/;

const everything = (reason: string): ProjectChange => ({ all: true, reason });

const withoutComments = (text: string) => text.replace(BLOCK_COMMENT, "").replace(LINE_COMMENT, "");

const closingParen = (text: string, open: number) => {
  let depth = 0;
  for (let at = open; at < text.length; at++) {
    if (text[at] === "(") depth++;
    if (text[at] === ")") depth--;
    if (depth === 0) return at;
  }
  return text.length - 1;
};

const packageDeclarations = (manifest: string): Array<string> => {
  const text = withoutComments(manifest);
  const declarations: Array<string> = [];
  let from = text.indexOf(PACKAGE_CALL);
  while (from !== -1) {
    const end = closingParen(text, from + PACKAGE_CALL.length - 1);
    declarations.push(text.slice(from, end + 1));
    from = text.indexOf(PACKAGE_CALL, end + 1);
  }
  return declarations;
};

const isLocal = (declaration: string) =>
  LOCAL_PATH.test(declaration) && !REMOTE_SOURCE.test(declaration);

const remoteDependencies = (manifest: string) =>
  packageDeclarations(manifest)
    .filter((declaration) => !isLocal(declaration))
    .map((declaration) => declaration.replace(/\s+/g, " "))
    .toSorted()
    .join("\n");

const localDependencies = (root: string, manifest: string) =>
  packageDeclarations(manifest)
    .filter(isLocal)
    .map((declaration) => posix.normalize(posix.join(root, LOCAL_PATH.exec(declaration)![1]!)))
    .map((dependency) => (dependency === "." ? "" : dependency));

const manifestPath = (root: string) => (root === "" ? "Package.swift" : `${root}/Package.swift`);

const manifestTexts = (base: Tree, head: Tree, path: string) =>
  [base.manifests?.get(path), head.manifests?.get(path)].filter((text) => text !== undefined);

// Package → the packages that depend on it by path in either version, so a dependency the change
// adds or removes counts too.
const packageDependents = (base: Tree, head: Tree, packageRoots: ReadonlyArray<string>) => {
  const dependents = new Map<string, Set<string>>();
  for (const root of packageRoots) {
    for (const text of manifestTexts(base, head, manifestPath(root))) {
      for (const dependency of localDependencies(root, text)) {
        const set = dependents.get(dependency) ?? new Set<string>();
        set.add(root);
        dependents.set(dependency, set);
      }
    }
  }
  return dependents;
};

const projectRootOf = (path: string) =>
  PBXPROJ.test(path) ? xcodeprojRoot(path) : directoryOf(path);

const projectTextsOf = (base: Tree, head: Tree, root: string) =>
  Arr.dedupe([...(base.manifests?.keys() ?? []), ...(head.manifests?.keys() ?? [])])
    .filter((path) => XCODE_PROJECT.test(path) && projectRootOf(path) === root)
    .flatMap((path) => manifestTexts(base, head, path));

// Over-approximates: the project names the package's folder anywhere in its text.
const usesAny = (texts: ReadonlyArray<string>, packages: ReadonlySet<string>) =>
  [...packages].some((root) => texts.some((text) => names(text, posix.basename(root))));

interface Layout {
  readonly roots: ReadonlyArray<string>;
  readonly packageRoots: ReadonlySet<string>;
  readonly testFiles: ReadonlyArray<string>;
}

const layoutOf = (base: Tree, head: Tree): Layout => {
  const paths = Arr.dedupe([...base.paths, ...head.paths]);
  const packageManifests = paths.filter((path) => PACKAGE_MANIFEST.test(path));
  const testFiles = [...head.swift].filter(([, facts]) => facts.tests > 0).map(([path]) => path);
  return {
    roots: projectRoots(paths),
    packageRoots: new Set(packageManifests.map(directoryOf)),
    testFiles,
  };
};

const ownerOf = (layout: Layout, file: string) => nearestRoot(layout.roots, file) ?? "";

// Roots with tests that are not packages (an app): its project files say whether it uses one.
const appsUsing = (base: Tree, head: Tree, layout: Layout, packages: ReadonlySet<string>) => {
  const owners = Arr.dedupe(layout.testFiles.map((file) => ownerOf(layout, file)));
  const apps = owners.filter((owner) => !layout.packageRoots.has(owner));
  const textsOf = (app: string) => projectTextsOf(base, head, app);
  const unknown = apps.find((app) => textsOf(app).length === 0);
  if (unknown !== undefined) return { unknown: unknown || "." };
  return { used: apps.filter((app) => usesAny(textsOf(app), packages)) };
};

export const packageChange = (
  path: string,
  base: Tree,
  head: Tree,
  options: Options,
): ProjectChange => {
  const before = base.manifests?.get(path);
  const after = head.manifests?.get(path);
  if (before === undefined || after === undefined) return everything("it was added or removed");
  const root = directoryOf(path);
  if (root === "") return everything("it is the repository's root package");
  if (remoteDependencies(before) !== remoteDependencies(after)) {
    return everything("an external dependency changed");
  }
  const layout = layoutOf(base, head);
  const dependents = packageDependents(base, head, [...layout.packageRoots]);
  const reached = new Set(withDependents([root], dependents));
  const apps = appsUsing(base, head, layout, reached);
  if (apps.unknown !== undefined) return everything(`${apps.unknown} has no project to read`);
  const affected = new Set([...reached, ...apps.used]);
  const tests = layout.testFiles
    .filter((file) => affected.has(ownerOf(layout, file)))
    .map((file) => targetOf(file, options.targets));
  return { all: false, changed: [root], tests: Arr.dedupe(tests).toSorted() };
};
