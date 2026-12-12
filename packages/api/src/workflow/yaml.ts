import { isMap, isNode, isScalar, isSeq, type Node, type Pair, type YAMLMap } from "yaml";

export interface Job {
  readonly id: string;
  readonly key: Node;
  readonly map: YAMLMap;
}

export interface Anchor {
  readonly key: Node;
  readonly value: Node | undefined;
}

const pairOf = (map: YAMLMap, key: string): Pair | undefined =>
  map.items.find((pair) => isScalar(pair.key) && pair.key.value === key);

export const nodeOf = (value: unknown): Node | undefined => (isNode(value) ? value : undefined);

export const valueOf = (map: YAMLMap, key: string): Node | undefined =>
  nodeOf(pairOf(map, key)?.value);

export const anchorOf = (map: YAMLMap, name: string): Anchor | undefined => {
  const pair = pairOf(map, name);
  const key = nodeOf(pair?.key);
  return key ? { key, value: nodeOf(pair?.value) } : undefined;
};

export const stringOf = (node: unknown): string | undefined => {
  if (!isScalar(node)) return undefined;
  if (typeof node.value === "string" || typeof node.value === "number") return String(node.value);
  return undefined;
};

export const mapOf = (node: unknown): YAMLMap | undefined => (isMap(node) ? node : undefined);

export const stringsIn = (node: unknown): ReadonlyArray<string> => {
  const single = stringOf(node);
  if (single !== undefined) return [single];
  if (isSeq(node)) return node.items.flatMap(stringsIn);
  if (isMap(node)) return node.items.flatMap((pair) => stringsIn(pair.value));
  return [];
};

export const isBlockMap = (node: Node | undefined): node is YAMLMap =>
  isMap(node) && !node.flow && node.items.length > 0;

export const jobsOf = (root: YAMLMap): ReadonlyArray<Job> => {
  const jobs = mapOf(valueOf(root, "jobs"));
  if (!jobs) return [];
  return jobs.items.flatMap((pair) => {
    const id = stringOf(pair.key);
    const key = nodeOf(pair.key);
    const map = mapOf(pair.value);
    return id !== undefined && key && map ? [{ id, key, map }] : [];
  });
};

export const stepsOf = (job: Job): ReadonlyArray<YAMLMap> => {
  const steps = valueOf(job.map, "steps");
  return isSeq(steps) ? steps.items.flatMap((step) => (isMap(step) ? [step] : [])) : [];
};

export const matrixOf = (job: Job): YAMLMap | undefined => {
  const strategy = mapOf(valueOf(job.map, "strategy"));
  return strategy ? mapOf(valueOf(strategy, "matrix")) : undefined;
};

export const triggersOf = (root: YAMLMap): ReadonlyArray<string> => {
  const on = valueOf(root, "on");
  if (isMap(on)) return on.items.flatMap((pair) => stringsIn(pair.key));
  return stringsIn(on);
};

export const isReusable = (root: YAMLMap) => triggersOf(root).includes("workflow_call");
