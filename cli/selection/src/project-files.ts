import { dirname } from "node:path";

// Which changed files an Xcode project can build from. A project names its files through groups
// (a folder, a file system synchronized group, a file reference) and its scripts through paths,
// and every one of those starts with a directory or file at the project's own level. A file
// below a top-level entry the project never names (a site/, a bot's .gannin/, an appcast.xml)
// is no input of any target, so changing it cannot change a test.

// Separators around a path component where a project file names it: `path = Orchard;`,
// `path = "My App";`, `"$(SRCROOT)/scripts/gen.sh"`, `name = appcast.xml;`.
const BEFORE = String.raw`(?:^|[\s"/=(])`;
const AFTER = String.raw`(?:[\s"/;)]|$)`;

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The first path component of `path` below `root` ("" is the repository's root).
const firstComponent = (root: string, path: string) => {
  const relative = root === "" ? path : path.slice(root.length + 1);
  return relative.split("/")[0] ?? relative;
};

const names = (text: string, component: string) =>
  new RegExp(`${BEFORE}${escaped(component)}${AFTER}`).test(text);

// The directory a .xcodeproj stands for: the one holding it.
export const xcodeprojRoot = (pbxproj: string) => {
  const parent = dirname(dirname(pbxproj));
  return parent === "." ? "" : parent;
};

// True when one of the root's project files names the top-level entry `path` lies below. With no
// project file text to read, every file counts as an input.
export const namedByProjects = (
  root: string,
  path: string,
  projectTexts: ReadonlyArray<string>,
): boolean => {
  if (projectTexts.length === 0) return true;
  const component = firstComponent(root, path);
  return projectTexts.some((text) => names(text, component));
};
