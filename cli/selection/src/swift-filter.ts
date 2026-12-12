import type { Selection } from "./select.ts";

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const filterOf = (id: string) => {
  const separator = id.indexOf("/");
  const target = escapeRegex(id.slice(0, separator));
  const suite = id.slice(separator + 1);
  if (suite.endsWith("()")) return `^${target}\\.${escapeRegex(suite.slice(0, -2))}\\(`;
  return `^${target}\\.${escapeRegex(suite)}/`;
};

export const swiftFilter = (s: Selection): string | null => {
  if (s.all) return null;
  if (s.ids.length === 0) return "^$";
  return s.ids.map(filterOf).join("|");
};
