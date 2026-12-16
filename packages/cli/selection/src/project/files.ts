import { dirname } from "node:path";

const BEFORE = String.raw`(?:^|[\s"/=(])`;
const AFTER = String.raw`(?:[\s"/;)]|$)`;

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const firstComponent = (root: string, path: string) => {
  const relative = root === "" ? path : path.slice(root.length + 1);
  return relative.split("/")[0] ?? relative;
};

export const names = (text: string, component: string) =>
  new RegExp(`${BEFORE}${escaped(component)}${AFTER}`).test(text);

export const xcodeprojRoot = (pbxproj: string) => {
  const parent = dirname(dirname(pbxproj));
  return parent === "." ? "" : parent;
};

export const namedByProjects = (
  root: string,
  path: string,
  projectTexts: ReadonlyArray<string>,
): boolean => {
  if (projectTexts.length === 0) return true;
  const component = firstComponent(root, path);
  return projectTexts.some((text) => names(text, component));
};
