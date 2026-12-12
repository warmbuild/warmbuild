import { dirname, join } from "node:path";
import { Option, Schema } from "effect";
import { parse } from "yaml";
import type { ReadFile } from "@warmbuild/core/checkout-files";

// The test targets `xcodebuild test -scheme …` can run. xcodebuild refuses the whole run when an
// -only-testing or -skip-testing names a target the scheme (or its test plan) does not hold, so
// selection passes it only these; Swift package test targets go to `swift test` instead.
// Read from XcodeGen's project.yml, or from an .xcodeproj's shared schemes and project file.

export interface SchemeTargets {
  // Null when the project could not be read: then xcodebuild runs everything.
  readonly targets: ReadonlySet<string> | null;
  readonly source: string;
}

const TEST_BUNDLE_TYPE = /^bundle\.(unit-test|ui-testing)$/;
const PBX_TEST_PRODUCT = /\.bundle\.(unit-test|ui-testing)$/;
const XCODEGEN_SPEC = /(^|\/)project\.yml$/;

const isTestType = (type: unknown) => typeof type === "string" && TEST_BUNDLE_TYPE.test(type);

// An .xctestplan: JSON naming its test targets.
const TestPlan = Schema.fromJsonString(
  Schema.Struct({
    testTargets: Schema.optional(
      Schema.Array(
        Schema.Struct({
          target: Schema.optional(Schema.Struct({ name: Schema.optional(Schema.String) })),
        }),
      ),
    ),
  }),
);

const planTargets = (text: string | null): Array<string> | null => {
  if (text === null) return null;
  const plan = Schema.decodeUnknownOption(TestPlan)(text);
  if (Option.isNone(plan)) return null;
  const entries = plan.value.testTargets ?? [];
  return entries.flatMap((entry) => (entry.target?.name ? [entry.target.name] : []));
};

// The targets of several test plans; null when one cannot be read.
const allPlanTargets = (texts: ReadonlyArray<string | null>): Array<string> | null => {
  const names: Array<string> = [];
  for (const text of texts) {
    const planNames = planTargets(text);
    if (!planNames) return null;
    names.push(...planNames);
  }
  return names;
};

// A scheme's test entry: a target name, `{ name: … }` / `{ target: … }`, or `package: Pkg/Target`
// (a local package's test target added to the scheme).
const entryName = (entry: unknown): string | null => {
  if (typeof entry === "string") return entry;
  if (!entry || typeof entry !== "object") return null;
  const fields = entry as { name?: unknown; target?: unknown; package?: unknown };
  if (typeof fields.name === "string") return fields.name;
  if (typeof fields.target === "string") return fields.target;
  if (typeof fields.package === "string") return fields.package.split("/").pop() ?? null;
  return null;
};

const entryNames = (entries: unknown) =>
  Array.isArray(entries) ? entries.flatMap((entry) => entryName(entry) ?? []) : [];

const objectOr = <A>(value: unknown, fallback: A): A =>
  (value && typeof value === "object" ? value : fallback) as A;

const parseYaml = (text: string): unknown => {
  try {
    return parse(text);
  } catch {
    return undefined;
  }
};

type XcodegenTargets = Record<string, Record<string, unknown> | null>;

interface SchemeSpec {
  readonly test?: { readonly targets?: unknown; readonly testPlans?: unknown };
}

// A target's own `scheme:` block.
interface TargetScheme {
  readonly testTargets?: unknown;
  readonly testPlans?: unknown;
}

const planPath = (plan: unknown) => {
  if (typeof plan === "string") return plan;
  if (plan && typeof plan === "object") return (plan as { path?: unknown }).path;
  return undefined;
};

// XcodeGen's `testPlans:` entries (paths relative to the spec), read; null when one is unreadable.
const xcodegenPlanTargets = (plans: unknown, dir: string, read: ReadFile) => {
  if (!Array.isArray(plans) || plans.length === 0) return null;
  const texts = plans.map((plan) => {
    const path = planPath(plan);
    return typeof path === "string" ? read(join(dir, path)) : null;
  });
  return allPlanTargets(texts);
};

const declaredTestTargets = (targets: XcodegenTargets) =>
  Object.entries(targets).flatMap(([name, target]) => (isTestType(target?.type) ? [name] : []));

// One XcodeGen spec: the named scheme's test targets (schemes:, a target's own scheme:, or the
// test plans either names), or every test target the spec declares.
const fromProjectYml = (
  text: string,
  dir: string,
  scheme: string | undefined,
  read: ReadFile,
): Array<string> | null => {
  const spec = parseYaml(text);
  if (!spec || typeof spec !== "object") return null;
  const fields = spec as Record<string, unknown>;
  const targets = objectOr<XcodegenTargets>(fields.targets, {});
  if (!scheme) return declaredTestTargets(targets);
  const schemes = objectOr<Record<string, SchemeSpec | null>>(fields.schemes, {});
  const named = schemes[scheme];
  if (named) {
    const plans = named.test?.testPlans;
    if (plans !== undefined) return xcodegenPlanTargets(plans, dir, read);
    return entryNames(named.test?.targets);
  }
  // A target's own `scheme:` makes a scheme named after the target.
  const own = targets[scheme]?.scheme as TargetScheme | undefined;
  if (!own || typeof own !== "object") return null;
  if (own.testPlans !== undefined) return xcodegenPlanTargets(own.testPlans, dir, read);
  return entryNames(own.testTargets);
};

const xmlAttr = (tag: string, name: string) =>
  new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`).exec(tag)?.[1];

const CONTAINER_PREFIX = "container:";

// A test plan reference is relative to the directory holding the .xcodeproj.
const referencedPlanPath = (reference: string | undefined, projectDir: string) => {
  if (!reference?.startsWith(CONTAINER_PREFIX)) return null;
  return join(dirname(projectDir), reference.slice(CONTAINER_PREFIX.length));
};

// A shared .xcscheme: its Testables, or the test plans it references.
const fromXcscheme = (text: string, projectDir: string, read: ReadFile): Array<string> | null => {
  const testAction = /<TestAction\b[\s\S]*?<\/TestAction>/.exec(text)?.[0];
  if (!testAction) return [];
  const planTags = [...testAction.matchAll(/<TestPlanReference\b[^>]*>/g)];
  if (planTags.length > 0) {
    const texts = planTags.map((tag) => {
      const path = referencedPlanPath(xmlAttr(tag[0], "reference"), projectDir);
      return path ? read(path) : null;
    });
    return allPlanTargets(texts);
  }
  const testables = /<Testables>[\s\S]*?<\/Testables>/.exec(testAction)?.[0] ?? "";
  const references = [...testables.matchAll(/<BuildableReference\b[^>]*>/g)];
  return references.flatMap((tag) => xmlAttr(tag[0], "BlueprintName") ?? []);
};

// Every native test target of a project.pbxproj.
const fromPbxproj = (text: string): Array<string> => {
  const names: Array<string> = [];
  for (const match of text.matchAll(/isa = PBXNativeTarget;([\s\S]*?)\n\t\t};/g)) {
    const body = match[1]!;
    const type = /productType = "([^"]+)";/.exec(body)?.[1] ?? "";
    const name = /\n\t\t\tname = "?([^";\n]+)"?;/.exec(body)?.[1];
    if (name && PBX_TEST_PRODUCT.test(type)) names.push(name);
  }
  return names;
};

interface Found {
  readonly names: ReadonlyArray<string>;
  readonly sources: ReadonlyArray<string>;
}

const fromXcodegen = (paths: ReadonlyArray<string>, read: ReadFile, scheme?: string): Found => {
  const names: Array<string> = [];
  const sources: Array<string> = [];
  for (const path of paths.filter((candidate) => XCODEGEN_SPEC.test(candidate))) {
    const text = read(path);
    const specNames = text === null ? null : fromProjectYml(text, dirname(path), scheme, read);
    if (specNames === null) continue;
    names.push(...specNames);
    sources.push(path);
  }
  return { names, sources };
};

// The shared scheme of that name in an .xcodeproj.
const fromSharedScheme = (
  paths: ReadonlyArray<string>,
  read: ReadFile,
  scheme: string,
): SchemeTargets | undefined => {
  const file = paths.find((path) => path.endsWith(`/xcshareddata/xcschemes/${scheme}.xcscheme`));
  if (!file) return undefined;
  const text = read(file);
  const project = file.slice(0, file.indexOf("/xcshareddata/"));
  const names = text !== null && project ? fromXcscheme(text, project, read) : null;
  return names ? { targets: new Set(names), source: file } : undefined;
};

const fromProjects = (paths: ReadonlyArray<string>, read: ReadFile): Found => {
  const names: Array<string> = [];
  const sources: Array<string> = [];
  const projects = paths.filter((candidate) => candidate.endsWith(".xcodeproj/project.pbxproj"));
  for (const path of projects) {
    const text = read(path);
    if (text === null) continue;
    names.push(...fromPbxproj(text));
    sources.push(path);
  }
  return { names, sources };
};

const notFound = (scheme: string | undefined): SchemeTargets => ({
  targets: null,
  source: scheme ? `no scheme ${scheme} found` : "no Xcode project found",
});

const fromFound = (found: Found): SchemeTargets | undefined =>
  found.sources.length > 0
    ? { targets: new Set(found.names), source: found.sources.join(", ") }
    : undefined;

export const schemeTargets = (
  paths: ReadonlyArray<string>,
  read: ReadFile,
  scheme?: string,
): SchemeTargets => {
  const xcodegen = fromFound(fromXcodegen(paths, read, scheme));
  if (xcodegen) return xcodegen;
  if (scheme) return fromSharedScheme(paths, read, scheme) ?? notFound(scheme);
  return fromFound(fromProjects(paths, read)) ?? notFound(scheme);
};
