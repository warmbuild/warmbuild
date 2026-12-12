import { createHash } from "node:crypto";
import type { KeyedTarget } from "./test-key.ts";

export interface Narrowing {
  readonly only: ReadonlyArray<string>;
  readonly skip: ReadonlyArray<string>;
  readonly rest: ReadonlyArray<string>;
}

const NARROWING_FLAG = /^-(only|skip)-testing(?::(.*))?$/;

export const parseArgs = (args: string): Narrowing => {
  const only: Array<string> = [];
  const skip: Array<string> = [];
  const rest: Array<string> = [];
  const words = args.split(/\s+/).filter(Boolean);
  let index = 0;
  while (index < words.length) {
    const word = words[index]!;
    index += 1;
    const match = NARROWING_FLAG.exec(word);
    if (!match) {
      rest.push(word);
      continue;
    }
    const idAfterColon = match[2];
    let id = idAfterColon;
    if (id === undefined) {
      id = words[index] ?? "";
      index += 1;
    }
    if (!id) continue;
    const list = match[1] === "only" ? only : skip;
    list.push(id);
  }
  return { only, skip, rest };
};

const touches = (id: string, target: string) => id === target || id.startsWith(`${target}/`);

export const merged = (a: Narrowing, b: Narrowing): Narrowing => ({
  only: [...a.only, ...b.only],
  skip: [...a.skip, ...b.skip],
  rest: [...a.rest, ...b.rest],
});

const insideOf = (target: string) => (id: string) => id.startsWith(`${target}/`);

const idsInsideTarget = (fixed: Narrowing, target: string) => ({
  only: fixed.only.filter(insideOf(target)).sort(),
  skip: fixed.skip.filter(insideOf(target)).sort(),
});

export const withFixedNarrowing = (
  targets: ReadonlyArray<KeyedTarget>,
  fixedArgs: string,
): Array<KeyedTarget> => {
  const fixed = parseArgs(fixedArgs);
  return targets.map((target) => {
    const ids = idsInsideTarget(fixed, target.name);
    if (ids.only.length === 0 && ids.skip.length === 0) return target;
    const material = JSON.stringify({ key: target.key, narrowed: ids });
    return { ...target, key: createHash("sha256").update(material).digest("hex") };
  });
};

export const scopeOf = (n: Narrowing, target: string): "none" | "whole" | "partial" => {
  if (n.skip.includes(target)) return "none";
  if (n.only.length > 0 && !n.only.some((id) => touches(id, target))) return "none";
  if (n.skip.some((id) => touches(id, target))) return "partial";
  if (n.only.length > 0 && !n.only.includes(target)) return "partial";
  return "whole";
};
