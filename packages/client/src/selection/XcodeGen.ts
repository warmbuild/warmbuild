import { isDeepStrictEqual } from "node:util";
import { parse } from "yaml";

// Which test targets an XcodeGen project.yml change can affect. Only a change confined to target
// blocks is narrowed: the test targets among the changed targets and every target that depends on
// them, directly or not. Anything else (settings, settingGroups, schemes, packages, options,
// includes, templates, a target's own scheme) can change every target, so it runs everything, and
// so does a file that does not parse.

export type ProjectChange =
  | { readonly all: true; readonly reason: string }
  | {
      readonly all: false;
      readonly changed: ReadonlyArray<string>;
      readonly tests: ReadonlyArray<string>;
    };

interface Target {
  readonly type?: unknown;
  readonly dependencies?: ReadonlyArray<{ readonly target?: unknown }>;
  readonly scheme?: unknown;
  readonly [key: string]: unknown;
}

interface Spec {
  // Everything but `targets:`.
  readonly rest: Record<string, unknown>;
  readonly targets: Record<string, Target>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const parseYaml = (text: string): unknown => {
  try {
    return parse(text);
  } catch {
    return undefined;
  }
};

const asSpec = (text: string): Spec | null => {
  const document = parseYaml(text);
  if (!isRecord(document)) return null;
  const { targets = {}, ...rest } = document;
  if (!isRecord(targets)) return null;
  return { rest, targets: targets as Record<string, Target> };
};

const TEST_BUNDLE_TYPE = /^bundle\.(unit-test|ui-testing)$/;

const isTest = (target: Target | undefined) =>
  typeof target?.type === "string" && TEST_BUNDLE_TYPE.test(target.type);

const dependenciesOf = (target: Target): Array<string> => {
  if (!Array.isArray(target.dependencies)) return [];
  return target.dependencies.flatMap((dependency) =>
    dependency && typeof dependency.target === "string" ? [dependency.target] : [],
  );
};

const unionKeys = (a: Record<string, unknown>, b: Record<string, unknown>) =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();

// Target → the targets that depend on it, in either version, so a dependency the change adds or
// removes counts too.
const dependentsOf = (specs: ReadonlyArray<Spec>) => {
  const dependents = new Map<string, Set<string>>();
  for (const spec of specs) {
    for (const [name, target] of Object.entries(spec.targets)) {
      if (!target || typeof target !== "object") continue;
      for (const dependency of dependenciesOf(target)) {
        const set = dependents.get(dependency) ?? new Set<string>();
        set.add(name);
        dependents.set(dependency, set);
      }
    }
  }
  return dependents;
};

// The changed targets and every target that depends on one, directly or not.
const withDependents = (changed: ReadonlyArray<string>, dependents: Map<string, Set<string>>) => {
  const reached = new Set(changed);
  const queue = [...changed];
  while (queue.length > 0) {
    const next = queue.shift()!;
    const fresh = [...(dependents.get(next) ?? [])].filter((name) => !reached.has(name));
    for (const name of fresh) reached.add(name);
    queue.push(...fresh);
  }
  return reached;
};

export const projectChange = (base: string, head: string): ProjectChange => {
  const before = asSpec(base);
  const after = asSpec(head);
  if (!before || !after) return { all: true, reason: "it does not parse" };
  const differs = (a: unknown, b: unknown) => !isDeepStrictEqual(a, b);
  const outside = unionKeys(before.rest, after.rest).find((key) =>
    differs(before.rest[key], after.rest[key]),
  );
  if (outside) return { all: true, reason: `its ${outside} changed` };
  const names = unionKeys(before.targets, after.targets);
  const changed = names.filter((name) => differs(before.targets[name], after.targets[name]));
  const withScheme = changed.find((name) =>
    differs(before.targets[name]?.scheme, after.targets[name]?.scheme),
  );
  if (withScheme) return { all: true, reason: `target ${withScheme}'s scheme changed` };
  const reached = withDependents(changed, dependentsOf([before, after]));
  const tests = [...reached].filter((name) => isTest(after.targets[name])).sort();
  return { all: false, changed, tests };
};
