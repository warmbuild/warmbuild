import { isDeepStrictEqual } from "node:util";
import { parse } from "yaml";

// Which test targets an XcodeGen project.yml change can affect. Only a change confined to target
// blocks is narrowed: the test targets among the changed targets and every target that depends on
// them, directly or not. Anything else (settings, settingGroups, schemes, packages, options,
// includes, templates, a target's own scheme) can change every target, so it runs everything, and
// so does a file that does not parse.

export type ProjectChange = { readonly all: true; readonly reason: string } | { readonly all: false; readonly changed: ReadonlyArray<string>; readonly tests: ReadonlyArray<string> };

interface Target {
  readonly type?: unknown;
  readonly dependencies?: ReadonlyArray<{ readonly target?: unknown }>;
  readonly scheme?: unknown;
  readonly [key: string]: unknown;
}

const asSpec = (text: string): { readonly rest: Record<string, unknown>; readonly targets: Record<string, Target> } | null => {
  try {
    const doc = parse(text) as unknown;
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) return null;
    const { targets = {}, ...rest } = doc as Record<string, unknown>;
    if (!targets || typeof targets !== "object" || Array.isArray(targets)) return null;
    return { rest, targets: targets as Record<string, Target> };
  } catch {
    return null;
  }
};

const isTest = (t: Target | undefined) => typeof t?.type === "string" && /^bundle\.(unit-test|ui-testing)$/.test(t.type);

const dependenciesOf = (t: Target): Array<string> =>
  Array.isArray(t.dependencies) ? t.dependencies.flatMap((d) => (d && typeof d.target === "string" ? [d.target] : [])) : [];

export const projectChange = (base: string, head: string): ProjectChange => {
  const a = asSpec(base);
  const b = asSpec(head);
  if (!a || !b) return { all: true, reason: "it does not parse" };
  const keys = [...new Set([...Object.keys(a.rest), ...Object.keys(b.rest)])].sort();
  const outside = keys.find((k) => !isDeepStrictEqual(a.rest[k], b.rest[k]));
  if (outside) return { all: true, reason: `its ${outside} changed` };
  const names = [...new Set([...Object.keys(a.targets), ...Object.keys(b.targets)])].sort();
  const changed = names.filter((n) => !isDeepStrictEqual(a.targets[n], b.targets[n]));
  const withScheme = changed.find((n) => !isDeepStrictEqual(a.targets[n]?.scheme, b.targets[n]?.scheme));
  if (withScheme) return { all: true, reason: `target ${withScheme}'s scheme changed` };
  // Dependents in either version, so a dependency the change adds or removes counts too.
  const dependents = new Map<string, Set<string>>();
  for (const spec of [a, b]) {
    for (const [name, t] of Object.entries(spec.targets)) {
      if (!t || typeof t !== "object") continue;
      for (const d of dependenciesOf(t)) {
        let set = dependents.get(d);
        if (!set) dependents.set(d, (set = new Set()));
        set.add(name);
      }
    }
  }
  const reached = new Set(changed);
  const queue = [...changed];
  while (queue.length > 0) for (const d of dependents.get(queue.shift()!) ?? []) if (!reached.has(d)) (reached.add(d), queue.push(d));
  const tests = [...reached].filter((n) => isTest(b.targets[n])).sort();
  return { all: false, changed, tests };
};
