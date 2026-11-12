import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { TestResult } from "@warmbuild/api";
import { treeHash } from "./Products.ts";

// The test-result cache's side of a CI job, between `xcodebuild build-for-testing` and
// `test-without-building`: one key per test target from what the tests will run (the test bundle,
// its host and every product it depends on, the destination, Xcode, the target's settings in the
// .xctestrun), and the targets an earlier pass with the same key lets the job skip.

export const PLAN_VERSION = 1;
export const KEY_VERSION = 1;

// A test target of an .xctestrun file, as plutil prints it.
export interface XctestrunTarget {
  readonly BlueprintName?: string;
  readonly TestBundlePath?: string;
  readonly TestHostPath?: string;
  readonly UITargetAppPath?: string;
  readonly DependentProductPaths?: ReadonlyArray<string>;
  readonly IsUITestBundle?: boolean;
  readonly [key: string]: unknown;
}

export interface TestTarget {
  readonly name: string;
  readonly configuration: string;
  // The .xctest bundle's name without the extension: what result bundles call the target.
  readonly bundle: string;
  readonly ui: boolean;
  // Absolute paths of what the tests load.
  readonly products: ReadonlyArray<string>;
  // The target's own settings with paths replaced by placeholders.
  readonly settings: unknown;
}

const PATH_KEYS = new Set(["DependentProductPaths", "TestBundlePath", "TestHostPath", "UITargetAppPath"]);

// A Simulator runtime is mounted under a name with a random suffix, different on every runner.
const CRYPTEX_MOUNT = /(\/var\/run\/com\.apple\.security\.cryptexd\/mnt\/[^/:]+?)\.[A-Za-z0-9]{6}(?=\/)/g;

const replacePaths = (value: unknown, dirs: ReadonlyArray<readonly [string, string]>): unknown => {
  if (typeof value === "string") return dirs.reduce((s, [dir, name]) => s.split(dir).join(name), value).replace(CRYPTEX_MOUNT, "$1");
  if (Array.isArray(value)) return value.map((v) => replacePaths(v, dirs));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, replacePaths((value as Record<string, unknown>)[k], dirs)]),
    );
  }
  return value;
};

// The test targets of a parsed .xctestrun (format 1: targets at the top level; format 2: under
// TestConfigurations).
export const testTargets = (xctestrun: Record<string, unknown>, file: string, derivedData?: string): Array<TestTarget> => {
  const root = dirname(file);
  const configurations = Array.isArray(xctestrun.TestConfigurations)
    ? (xctestrun.TestConfigurations as Array<{ Name?: string; TestTargets?: Array<XctestrunTarget> }>).map((c) => ({ name: c.Name ?? "", targets: c.TestTargets ?? [] }))
    : [
        {
          name: "",
          targets: Object.entries(xctestrun)
            .filter(([k, v]) => !k.startsWith("__") && v && typeof v === "object" && "TestBundlePath" in (v as object))
            .map(([k, v]) => ({ BlueprintName: k, ...(v as XctestrunTarget) })),
        },
      ];
  const out: Array<TestTarget> = [];
  for (const c of configurations) {
    for (const t of c.targets) {
      const expand = (p: string, host?: string) => p.replace("__TESTROOT__", root).replace("__TESTHOST__", host ?? root);
      const host = t.TestHostPath ? expand(t.TestHostPath) : undefined;
      const bundle = t.TestBundlePath ? expand(t.TestBundlePath, host) : undefined;
      const products = new Set<string>();
      for (const p of t.DependentProductPaths ?? []) products.add(expand(p, host));
      if (bundle) products.add(bundle);
      if (host) products.add(host);
      if (t.UITargetAppPath) products.add(expand(t.UITargetAppPath, host));
      const name = t.BlueprintName ?? (bundle ? basename(bundle, ".xctest") : "");
      if (!name || !bundle) continue;
      const settings = Object.fromEntries(Object.entries(t).filter(([k]) => !PATH_KEYS.has(k)));
      const dirs: Array<readonly [string, string]> = [[root, "__TESTROOT__"], ...(derivedData ? [[derivedData, "__DERIVED_DATA__"] as const] : [])];
      out.push({
        name,
        configuration: c.name,
        bundle: basename(bundle, ".xctest"),
        ui: t.IsUITestBundle === true || "UITargetAppPath" in t,
        products: [...products].sort(),
        settings: replacePaths(settings, dirs),
      });
    }
  }
  return out;
};

export interface Destination {
  // What the key holds: platform, OS build and device type (or the destination as given).
  readonly description: string;
  readonly key: string;
}

export interface KeyInputs {
  readonly xcode: string;
  readonly destination: Destination;
  // TEST_RUNNER_ variables: xcodebuild hands them to the tests.
  readonly env: Readonly<Record<string, string>>;
  // Anything else the workflow says changes results.
  readonly extra: string;
  // The checkout, whose Metal sources a Metal library with debug info is keyed by.
  readonly workspace?: string;
}

export interface KeyedTarget extends TestTarget {
  readonly key: string;
  // Relative product path → hash, for comparing two builds.
  readonly productHashes: ReadonlyArray<readonly [string, string]>;
}

// Inside an app, PlugIns holds every test bundle hosted by it; a target's key holds only its own,
// so changing one test target does not change the keys of the others.
const otherBundles = (own: string) => (relative: string) => /(^|\/)PlugIns\/[^/]+\.xctest$/.test(relative) && basename(relative) !== `${own}.xctest`;

export const keyOf = (target: TestTarget, inputs: KeyInputs, root: string, memo?: Map<string, string>): KeyedTarget => {
  const productHashes = target.products.map((p) => {
    const relative = p.startsWith(`${root}/`) ? p.slice(root.length + 1) : basename(p);
    if (!existsSync(p)) return [relative, "missing"] as const;
    return [relative, treeHash(p, { skip: otherBundles(target.bundle), ...(memo ? { memo } : {}), ...(inputs.workspace ? { workspace: inputs.workspace } : {}) }).hash] as const;
  });
  const material = {
    v: KEY_VERSION,
    target: target.name,
    configuration: target.configuration,
    xcode: inputs.xcode,
    destination: inputs.destination.key,
    products: productHashes,
    settings: target.settings,
    env: Object.fromEntries(Object.entries(inputs.env).sort(([a], [b]) => a.localeCompare(b))),
    extra: inputs.extra,
  };
  return { ...target, key: createHash("sha256").update(JSON.stringify(material)).digest("hex"), productHashes };
};

export const testRunnerEnv = (env: NodeJS.ProcessEnv): Record<string, string> =>
  Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => e[0].startsWith("TEST_RUNNER_") && typeof e[1] === "string"));

// -only-testing / -skip-testing arguments, split into words.
export interface Narrowing {
  readonly only: ReadonlyArray<string>;
  readonly skip: ReadonlyArray<string>;
  // Everything else in the arguments, passed through.
  readonly rest: ReadonlyArray<string>;
}

export const parseArgs = (args: string): Narrowing => {
  const only: Array<string> = [];
  const skip: Array<string> = [];
  const rest: Array<string> = [];
  const words = args.split(/\s+/).filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    const m = /^-(only|skip)-testing(?::(.*))?$/.exec(w);
    if (!m) rest.push(w);
    else {
      const id = m[2] ?? words[++i] ?? "";
      if (id) (m[1] === "only" ? only : skip).push(id);
    }
  }
  return { only, skip, rest };
};

const touches = (id: string, target: string) => id === target || id.startsWith(`${target}/`);

// How the arguments run a target: not at all, whole, or narrowed to some of its tests.
export const scopeOf = (n: Narrowing, target: string): "none" | "whole" | "partial" => {
  if (n.skip.includes(target)) return "none";
  if (n.only.length > 0 && !n.only.some((id) => touches(id, target))) return "none";
  if (n.skip.some((id) => touches(id, target))) return "partial";
  if (n.only.length > 0 && !n.only.includes(target)) return "partial";
  return "whole";
};

export interface PlannedTarget {
  readonly target: string;
  readonly configuration: string;
  readonly bundle: string;
  readonly key: string;
  readonly scope: "whole" | "partial";
  readonly reused: TestResult | null;
}

export interface Plan {
  readonly version: number;
  readonly createdAt: number;
  readonly off: string | null;
  readonly targets: ReadonlyArray<PlannedTarget>;
  // The arguments for `xcodebuild test-without-building`.
  readonly args: ReadonlyArray<string>;
  // all: nothing left out; some: some tests left out; none: nothing to run.
  readonly tests: "all" | "some" | "none";
}

// Which targets to skip, given the earlier passes the server found. A target is skipped only when
// every test configuration that runs it has a pass.
export const plan = (
  targets: ReadonlyArray<KeyedTarget>,
  args: string,
  found: ReadonlyArray<TestResult>,
  off: string | null,
  now = Date.now(),
): Plan => {
  const narrowing = parseArgs(args);
  const byKey = new Map(found.map((r) => [r.key, r]));
  const planned: Array<PlannedTarget> = [];
  for (const t of targets) {
    const scope = scopeOf(narrowing, t.name);
    if (scope === "none") continue;
    planned.push({ target: t.name, configuration: t.configuration, bundle: t.bundle, key: t.key, scope, reused: off ? null : (byKey.get(t.key) ?? null) });
  }
  const names = [...new Set(planned.map((p) => p.target))];
  const reusedNames = new Set(names.filter((n) => planned.filter((p) => p.target === n).every((p) => p.reused)));
  // A target run only in some configurations keeps running in all of them; its passes still count.
  const final = planned.map((p) => (reusedNames.has(p.target) ? p : { ...p, reused: null }));
  const only = narrowing.only.filter((id) => !reusedNames.has(id.split("/")[0]!));
  const skip = [...narrowing.skip.filter((id) => !reusedNames.has(id.split("/")[0]!)), ...[...reusedNames].sort()];
  const left = names.filter((n) => !reusedNames.has(n));
  const emptied = narrowing.only.length > 0 && only.length === 0;
  const tests = left.length === 0 || emptied ? "none" : skip.length > 0 || only.length > 0 ? "some" : "all";
  return {
    version: PLAN_VERSION,
    createdAt: now,
    off,
    targets: final,
    args: [...narrowing.rest, ...only.map((id) => `-only-testing:${id}`), ...skip.map((id) => `-skip-testing:${id}`)],
    tests,
  };
};

// A full run on request: a token in the head commit's message or the pull request's title or body.
export const FULL_RUN_TOKEN = "[warmbuild full tests]";

export const forcedOff = (event: unknown): string | null => {
  if (!event || typeof event !== "object") return null;
  const e = event as { head_commit?: { message?: string }; pull_request?: { title?: string; body?: string | null } };
  const texts = [e.head_commit?.message, e.pull_request?.title, e.pull_request?.body];
  return texts.some((t) => t?.toLowerCase().includes(FULL_RUN_TOKEN)) ? `${FULL_RUN_TOKEN} asked for every test` : null;
};

const short = (sha: string) => sha.slice(0, 7);

export const markdown = (p: Plan, repository: string): string => {
  if (p.off) return `**Test cache:** off (${p.off}); passing targets are still recorded.\n`;
  if (p.targets.length === 0) return "**Test cache:** no test target runs.\n";
  const reused = p.targets.filter((t) => t.reused);
  const seen = new Set<string>();
  const rows = p.targets.flatMap((t) => {
    const id = `${t.target}\0${t.configuration}`;
    if (seen.has(id)) return [];
    seen.add(id);
    const from = t.reused;
    const what = from
      ? `reused from run [${from.runId}](https://github.com/${repository}/actions/runs/${from.runId}) (commit ${short(from.sha)}): ${from.tests} tests, ${Math.round(from.durationMs / 1000)} s`
      : t.scope === "partial"
        ? "runs some tests (not recorded: a partial run)"
        : "runs (recorded if it passes)";
    return [`| ${t.target}${t.configuration && t.configuration !== "Test Scheme Action" ? ` (${t.configuration})` : ""} | ${what} |`];
  });
  const head =
    p.tests === "none"
      ? `**Test cache:** every test target passed before with the same products; nothing runs.`
      : `**Test cache:** ${new Set(reused.map((t) => t.target)).size} of ${new Set(p.targets.map((t) => t.target)).size} test targets reused.`;
  return [head, "", "| Test target | |", "| --- | --- |", ...rows, ""].join("\n");
};

export const findXctestrun = (derivedData: string, list: (dir: string) => ReadonlyArray<string>): Array<string> => {
  const products = join(derivedData, "Build", "Products");
  return list(products)
    .filter((f) => f.endsWith(".xctestrun"))
    .map((f) => join(products, f));
};
