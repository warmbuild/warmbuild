import { dirname, join } from "node:path";
import { parse } from "yaml";

// The test targets `xcodebuild test -scheme …` can run. xcodebuild refuses the whole run when an
// -only-testing or -skip-testing names a target the scheme (or its test plan) does not hold, so
// selection passes it only these; Swift package test targets go to `swift test` instead.
// Read from XcodeGen's project.yml, or from an .xcodeproj's shared schemes and project file.

export interface SchemeTargets {
  // Null when the project could not be read: then xcodebuild runs everything.
  readonly targets: ReadonlySet<string> | null;
  readonly source: string;
}

const isTestType = (type: unknown) => typeof type === "string" && /^bundle\.(unit-test|ui-testing)$/.test(type);

const planTargets = (text: string | null): Array<string> | null => {
  if (text === null) return null;
  try {
    const plan = JSON.parse(text) as { testTargets?: Array<{ target?: { name?: string } }> };
    return (plan.testTargets ?? []).flatMap((t) => (t.target?.name ? [t.target.name] : []));
  } catch {
    return null;
  }
};

const entryName = (e: unknown): string | null => {
  if (typeof e === "string") return e;
  if (e && typeof e === "object") {
    const o = e as { name?: unknown; target?: unknown; package?: unknown };
    for (const v of [o.name, o.target]) if (typeof v === "string") return v;
    // `package: Name/TargetName` (a local package's test target added to the scheme).
    if (typeof o.package === "string") return o.package.split("/").pop() ?? null;
  }
  return null;
};

// One XcodeGen spec: the named scheme's test targets (schemes:, a target's own scheme:, or the
// test plans either names), or every test target the spec declares.
const fromProjectYml = (text: string, dir: string, scheme: string | undefined, read: (path: string) => string | null): Array<string> | null => {
  let spec: Record<string, unknown>;
  try {
    spec = parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!spec || typeof spec !== "object") return null;
  const targets = (spec.targets && typeof spec.targets === "object" ? spec.targets : {}) as Record<string, Record<string, unknown> | null>;
  if (!scheme) return Object.entries(targets).flatMap(([name, t]) => (isTestType(t?.type) ? [name] : []));
  const fromPlans = (plans: unknown): Array<string> | null => {
    if (!Array.isArray(plans) || plans.length === 0) return null;
    const out: Array<string> = [];
    for (const p of plans) {
      const path = typeof p === "string" ? p : p && typeof p === "object" ? (p as { path?: unknown }).path : undefined;
      const names = typeof path === "string" ? planTargets(read(join(dir, path))) : null;
      if (!names) return null;
      out.push(...names);
    }
    return out;
  };
  const schemes = (spec.schemes && typeof spec.schemes === "object" ? spec.schemes : {}) as Record<string, { test?: { targets?: unknown; testPlans?: unknown } } | null>;
  const s = schemes[scheme];
  if (s) {
    const plans = s.test?.testPlans;
    if (plans !== undefined) return fromPlans(plans);
    return Array.isArray(s.test?.targets) ? s.test.targets.flatMap((e) => entryName(e) ?? []) : [];
  }
  // A target's own `scheme:` makes a scheme named after the target.
  const own = targets[scheme]?.scheme as { testTargets?: unknown; testPlans?: unknown } | undefined;
  if (own && typeof own === "object") {
    if (own.testPlans !== undefined) return fromPlans(own.testPlans);
    return Array.isArray(own.testTargets) ? own.testTargets.flatMap((e) => entryName(e) ?? []) : [];
  }
  return null;
};

const xmlAttr = (tag: string, name: string) => new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`).exec(tag)?.[1];

// A shared .xcscheme: its Testables, or the test plans it references.
const fromXcscheme = (text: string, projectDir: string, read: (path: string) => string | null): Array<string> | null => {
  const testAction = /<TestAction\b[\s\S]*?<\/TestAction>/.exec(text)?.[0];
  if (!testAction) return [];
  const plans = [...testAction.matchAll(/<TestPlanReference\b[^>]*>/g)].map((m) => xmlAttr(m[0], "reference"));
  if (plans.length > 0) {
    const out: Array<string> = [];
    for (const ref of plans) {
      const path = ref?.startsWith("container:") ? join(dirname(projectDir), ref.slice("container:".length)) : null;
      const names = path ? planTargets(read(path)) : null;
      if (!names) return null;
      out.push(...names);
    }
    return out;
  }
  const testables = /<Testables>[\s\S]*?<\/Testables>/.exec(testAction)?.[0] ?? "";
  return [...testables.matchAll(/<BuildableReference\b[^>]*>/g)].flatMap((m) => xmlAttr(m[0], "BlueprintName") ?? []);
};

// Every native test target of a project.pbxproj.
const fromPbxproj = (text: string): Array<string> => {
  const out: Array<string> = [];
  for (const m of text.matchAll(/isa = PBXNativeTarget;([\s\S]*?)\n\t\t};/g)) {
    const body = m[1]!;
    const type = /productType = "([^"]+)";/.exec(body)?.[1] ?? "";
    const name = /\n\t\t\tname = "?([^";\n]+)"?;/.exec(body)?.[1];
    if (name && /\.bundle\.(unit-test|ui-testing)$/.test(type)) out.push(name);
  }
  return out;
};

export const schemeTargets = (paths: ReadonlyArray<string>, read: (path: string) => string | null, scheme?: string): SchemeTargets => {
  const found = new Set<string>();
  const sources: Array<string> = [];
  for (const p of paths.filter((p) => /(^|\/)project\.yml$/.test(p))) {
    const text = read(p);
    const names = text === null ? null : fromProjectYml(text, dirname(p), scheme, read);
    if (names === null) continue;
    names.forEach((n) => found.add(n));
    sources.push(p);
  }
  if (sources.length === 0) {
    if (scheme) {
      const file = paths.find((p) => p.endsWith(`/xcshareddata/xcschemes/${scheme}.xcscheme`));
      const text = file ? read(file) : null;
      const project = file?.slice(0, file.indexOf("/xcshareddata/"));
      const names = text !== null && project ? fromXcscheme(text, project, read) : null;
      if (names) return { targets: new Set(names), source: file! };
    } else {
      for (const p of paths.filter((p) => p.endsWith(".xcodeproj/project.pbxproj"))) {
        const text = read(p);
        if (text === null) continue;
        fromPbxproj(text).forEach((n) => found.add(n));
        sources.push(p);
      }
    }
  }
  if (sources.length === 0) return { targets: null, source: scheme ? `no scheme ${scheme} found` : "no Xcode project found" };
  return { targets: found, source: sources.join(", ") };
};
