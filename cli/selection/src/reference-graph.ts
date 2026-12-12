import { Array as Arr } from "effect";
import type { Tree } from "./select.ts";
import type { SwiftFacts } from "./swift-source.ts";

type Graph = Map<string, Set<string>>;

const addEdge = (graph: Graph, from: string, to: string) => {
  const targets = graph.get(from) ?? new Set<string>();
  targets.add(to);
  graph.set(from, targets);
};

const swiftFilesOf = (trees: ReadonlyArray<Tree>) => trees.flatMap((tree) => [...tree.swift]);

// Extensions count only for types the repository declares, so `extension View` does not tie
// every view to every other.
const typeOwners = (files: ReadonlyArray<readonly [string, SwiftFacts]>): Graph => {
  const owners: Graph = new Map();
  for (const [path, facts] of files) {
    for (const type of facts.declares) addEdge(owners, type, path);
  }
  for (const [path, facts] of files) {
    const declaredHere = facts.extends.filter((type) => owners.has(type));
    for (const type of declaredHere) addEdge(owners, type, path);
  }
  return owners;
};

const mentionedFiles = (path: string, facts: SwiftFacts, owners: Graph) => {
  const owning = facts.mentions.flatMap((type) => [...(owners.get(type) ?? [])]);
  return new Set(owning.filter((owner) => owner !== path));
};

export const referenceGraph = (trees: ReadonlyArray<Tree>): Map<string, Set<string>> => {
  const files = swiftFilesOf(trees);
  const owners = typeOwners(files);
  const edges: Graph = new Map();
  for (const [path, facts] of files) {
    const known = edges.get(path) ?? new Set<string>();
    for (const target of mentionedFiles(path, facts, owners)) known.add(target);
    edges.set(path, known);
  }
  return edges;
};

export const reachWithin = (
  edges: ReadonlyMap<string, ReadonlySet<string>>,
  from: string,
  depth: number,
): Set<string> => {
  const seen = new Set([from]);
  let frontier = [from];
  for (let hop = 0; hop < depth && frontier.length > 0; hop++) {
    const next = frontier.flatMap((file) => [...(edges.get(file) ?? [])]);
    const fresh = Arr.dedupe(next.filter((file) => !seen.has(file)));
    for (const file of fresh) seen.add(file);
    frontier = fresh;
  }
  return seen;
};
