import { createHash } from "node:crypto";
import { basename, dirname } from "node:path";
import { TestResult } from "@warmbuild/api/CacheApi";
import { Effect, Option, Schema } from "effect";
import { exists } from "@warmbuild/core/files";
import { treeHash } from "./products.ts";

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

const PATH_KEYS = new Set([
  "DependentProductPaths",
  "TestBundlePath",
  "TestHostPath",
  "UITargetAppPath",
]);

// A Simulator runtime is mounted under a name with a random suffix, different on every runner.
const CRYPTEX_MOUNT =
  /(\/var\/run\/com\.apple\.security\.cryptexd\/mnt\/[^/:]+?)\.[A-Za-z0-9]{6}(?=\/)/g;

type Placeholders = ReadonlyArray<readonly [string, string]>;

const replacePaths = (value: unknown, placeholders: Placeholders): unknown => {
  if (typeof value === "string") {
    const replaced = placeholders.reduce((text, [dir, name]) => text.split(dir).join(name), value);
    return replaced.replace(CRYPTEX_MOUNT, "$1");
  }
  if (Array.isArray(value)) return value.map((item) => replacePaths(item, placeholders));
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return Object.fromEntries(keys.map((key) => [key, replacePaths(record[key], placeholders)]));
  }
  return value;
};

interface Configuration {
  readonly name: string;
  readonly targets: ReadonlyArray<XctestrunTarget>;
}

const isTargetEntry = ([key, value]: readonly [string, unknown]) =>
  !key.startsWith("__") && !!value && typeof value === "object" && "TestBundlePath" in value;

// Format 1: targets at the top level; format 2: under TestConfigurations.
const configurationsOf = (xctestrun: Record<string, unknown>): Array<Configuration> => {
  if (Array.isArray(xctestrun.TestConfigurations)) {
    const configurations = xctestrun.TestConfigurations as Array<{
      Name?: string;
      TestTargets?: Array<XctestrunTarget>;
    }>;
    return configurations.map((c) => ({ name: c.Name ?? "", targets: c.TestTargets ?? [] }));
  }
  const targets = Object.entries(xctestrun)
    .filter(isTargetEntry)
    .map(([key, value]) => ({ BlueprintName: key, ...(value as XctestrunTarget) }));
  return [{ name: "", targets }];
};

// One target of a configuration, its paths expanded; undefined without a name or a test bundle.
const testTargetOf = (
  target: XctestrunTarget,
  configuration: string,
  root: string,
  placeholders: Placeholders,
): TestTarget | undefined => {
  const expand = (path: string, host?: string) =>
    path.replace("__TESTROOT__", root).replace("__TESTHOST__", host ?? root);
  const host = target.TestHostPath ? expand(target.TestHostPath) : undefined;
  const bundle = target.TestBundlePath ? expand(target.TestBundlePath, host) : undefined;
  const name = target.BlueprintName ?? (bundle ? basename(bundle, ".xctest") : "");
  if (!name || !bundle) return undefined;
  const products = new Set<string>();
  for (const path of target.DependentProductPaths ?? []) products.add(expand(path, host));
  products.add(bundle);
  if (host) products.add(host);
  if (target.UITargetAppPath) products.add(expand(target.UITargetAppPath, host));
  const entries = Object.entries(target).filter(([key]) => !PATH_KEYS.has(key));
  const settings = Object.fromEntries(entries);
  return {
    name,
    configuration,
    bundle: basename(bundle, ".xctest"),
    ui: target.IsUITestBundle === true || "UITargetAppPath" in target,
    products: [...products].sort(),
    settings: replacePaths(settings, placeholders),
  };
};

// The test targets of a parsed .xctestrun.
export const testTargets = (
  xctestrun: Record<string, unknown>,
  file: string,
  derivedData?: string,
): Array<TestTarget> => {
  const root = dirname(file);
  const placeholders: Placeholders = [
    [root, "__TESTROOT__"],
    ...(derivedData ? [[derivedData, "__DERIVED_DATA__"] as const] : []),
  ];
  return configurationsOf(xctestrun).flatMap((configuration) =>
    configuration.targets.flatMap((target) => {
      const testTarget = testTargetOf(target, configuration.name, root, placeholders);
      return testTarget ? [testTarget] : [];
    }),
  );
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

const OTHER_TEST_BUNDLE = /(^|\/)PlugIns\/[^/]+\.xctest$/;

// Inside an app, PlugIns holds every test bundle hosted by it; a target's key holds only its own,
// so changing one test target does not change the keys of the others.
const otherBundles = (own: string) => (relative: string) =>
  OTHER_TEST_BUNDLE.test(relative) && basename(relative) !== `${own}.xctest`;

const productHash = (
  target: TestTarget,
  inputs: KeyInputs,
  root: string,
  product: string,
  memo: Map<string, string> | undefined,
) =>
  Effect.gen(function* () {
    const relative = product.startsWith(`${root}/`)
      ? product.slice(root.length + 1)
      : basename(product);
    if (!(yield* exists(product))) return [relative, "missing"] as const;
    const tree = yield* treeHash(product, {
      skip: otherBundles(target.bundle),
      ...(memo ? { memo } : {}),
      ...(inputs.workspace ? { workspace: inputs.workspace } : {}),
    });
    return [relative, tree.hash] as const;
  });

const sortedRecord = (record: Readonly<Record<string, string>>) =>
  Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)));

export const keyOf = Effect.fn("keyOf")(function* (
  target: TestTarget,
  inputs: KeyInputs,
  root: string,
  memo?: Map<string, string>,
) {
  const productHashes = yield* Effect.forEach(target.products, (product) =>
    productHash(target, inputs, root, product, memo),
  );
  const material = {
    v: KEY_VERSION,
    target: target.name,
    configuration: target.configuration,
    xcode: inputs.xcode,
    destination: inputs.destination.key,
    products: productHashes,
    settings: target.settings,
    env: sortedRecord(inputs.env),
    extra: inputs.extra,
  };
  const key = createHash("sha256").update(JSON.stringify(material)).digest("hex");
  const keyed: KeyedTarget = { ...target, key, productHashes };
  return keyed;
});

const TEST_RUNNER_PREFIX = "TEST_RUNNER_";

// The TEST_RUNNER_ variables of an environment.
export const testRunnerEnv = (
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(env).filter(
      (entry): entry is [string, string] =>
        entry[0].startsWith(TEST_RUNNER_PREFIX) && typeof entry[1] === "string",
    ),
  );

// -only-testing / -skip-testing arguments, split into words.
export interface Narrowing {
  readonly only: ReadonlyArray<string>;
  readonly skip: ReadonlyArray<string>;
  // Everything else in the arguments, passed through.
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
    // `-only-testing:Id` carries the id; `-only-testing Id` takes the next word.
    let id = match[2];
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

const merged = (a: Narrowing, b: Narrowing): Narrowing => ({
  only: [...a.only, ...b.only],
  skip: [...a.skip, ...b.skip],
  rest: [...a.rest, ...b.rest],
});

const insideOf = (target: string) => (id: string) => id.startsWith(`${target}/`);

// The workflow's own narrowing inside one target (a CI skip list of suites and tests), as part of
// its key: the same products with the same tests left out give the same result, so such a run is
// recorded. Naming the whole target narrows nothing inside it.
const fixedIds = (fixed: Narrowing, target: string) => ({
  only: fixed.only.filter(insideOf(target)).sort(),
  skip: fixed.skip.filter(insideOf(target)).sort(),
});

// Targets keyed with the workflow's own narrowing of each; a target it does not narrow keeps its
// key, so earlier passes still count.
export const withFixedNarrowing = (
  targets: ReadonlyArray<KeyedTarget>,
  fixedArgs: string,
): Array<KeyedTarget> => {
  const fixed = parseArgs(fixedArgs);
  return targets.map((target) => {
    const ids = fixedIds(fixed, target.name);
    if (ids.only.length === 0 && ids.skip.length === 0) return target;
    const material = JSON.stringify({ key: target.key, narrowed: ids });
    return { ...target, key: createHash("sha256").update(material).digest("hex") };
  });
};

// How the arguments run a target: not at all, whole, or narrowed to some of its tests.
export const scopeOf = (n: Narrowing, target: string): "none" | "whole" | "partial" => {
  if (n.skip.includes(target)) return "none";
  if (n.only.length > 0 && !n.only.some((id) => touches(id, target))) return "none";
  if (n.skip.some((id) => touches(id, target))) return "partial";
  if (n.only.length > 0 && !n.only.includes(target)) return "partial";
  return "whole";
};

export const PlannedTarget = Schema.Struct({
  target: Schema.String,
  configuration: Schema.String,
  bundle: Schema.String,
  key: Schema.String,
  scope: Schema.Literals(["whole", "partial"]),
  reused: Schema.NullOr(TestResult),
});
export type PlannedTarget = typeof PlannedTarget.Type;

// What `warmbuild test-cache plan --out` writes for the post step (WARMBUILD_TEST_CACHE).
export const Plan = Schema.Struct({
  version: Schema.Number,
  createdAt: Schema.Number,
  off: Schema.NullOr(Schema.String),
  targets: Schema.Array(PlannedTarget),
  // The arguments for `xcodebuild test-without-building`.
  args: Schema.Array(Schema.String),
  // all: nothing left out; some: some tests left out; none: nothing to run.
  tests: Schema.Literals(["all", "some", "none"]),
});
export type Plan = typeof Plan.Type;

const targetOfId = (id: string) => id.split("/")[0]!;

// Targets whose every planned configuration has a pass.
const reusedTargets = (planned: ReadonlyArray<PlannedTarget>) => {
  const names = [...new Set(planned.map((entry) => entry.target))];
  const allReused = (name: string) =>
    planned.filter((entry) => entry.target === name).every((entry) => entry.reused);
  return { names, reused: new Set(names.filter(allReused)) };
};

const testsLeft = (
  left: ReadonlyArray<string>,
  emptied: boolean,
  narrowed: boolean,
): Plan["tests"] => {
  if (left.length === 0 || emptied) return "none";
  return narrowed ? "some" : "all";
};

// How a target runs: not at all when any narrowing leaves it out, partial when `args` (test
// selection's) narrows it, whole when only the workflow's own `fixed` narrowing does, which its key
// holds (withFixedNarrowing).
const plannedScope = (all: Narrowing, selection: Narrowing, target: string) => {
  if (scopeOf(all, target) === "none") return "none";
  return scopeOf(selection, target);
};

// Which targets to skip, given the earlier passes the server found. A target is skipped only when
// every test configuration that runs it has a pass. `fixed` is the workflow's own narrowing,
// `args` the rest (test selection's).
export const plan = (
  targets: ReadonlyArray<KeyedTarget>,
  args: string,
  found: ReadonlyArray<TestResult>,
  off: string | null,
  now = Date.now(),
  fixed = "",
): Plan => {
  const selection = parseArgs(args);
  const narrowing = merged(parseArgs(fixed), selection);
  const byKey = new Map(found.map((result) => [result.key, result]));
  const planned: Array<PlannedTarget> = [];
  for (const target of targets) {
    const scope = plannedScope(narrowing, selection, target.name);
    if (scope === "none") continue;
    const reused = off ? null : (byKey.get(target.key) ?? null);
    const { name, configuration, bundle, key } = target;
    planned.push({ target: name, configuration, bundle, key, scope, reused });
  }
  const { names, reused } = reusedTargets(planned);
  // A target run only in some configurations keeps running in all of them; its passes still count.
  const final = planned.map((entry) =>
    reused.has(entry.target) ? entry : { ...entry, reused: null },
  );
  const notReused = (id: string) => !reused.has(targetOfId(id));
  const only = narrowing.only.filter(notReused);
  const skip = [...narrowing.skip.filter(notReused), ...[...reused].sort()];
  const left = names.filter((name) => !reused.has(name));
  const emptied = narrowing.only.length > 0 && only.length === 0;
  return {
    version: PLAN_VERSION,
    createdAt: now,
    off,
    targets: final,
    args: [
      ...narrowing.rest,
      ...only.map((id) => `-only-testing:${id}`),
      ...skip.map((id) => `-skip-testing:${id}`),
    ],
    tests: testsLeft(left, emptied, skip.length > 0 || only.length > 0),
  };
};

// A full run on request: a token in the head commit's message or the pull request's title or body.
export const FULL_RUN_TOKEN = "[warmbuild full tests]";

// The parts of a push or pull_request event that can ask for a full run.
const RunEvent = Schema.Struct({
  head_commit: Schema.optional(
    Schema.NullOr(Schema.Struct({ message: Schema.optional(Schema.String) })),
  ),
  pull_request: Schema.optional(
    Schema.Struct({
      title: Schema.optional(Schema.String),
      body: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
});

export const forcedOff = (event: unknown): string | null => {
  const decoded = Schema.decodeUnknownOption(RunEvent)(event);
  if (Option.isNone(decoded)) return null;
  const { head_commit: headCommit, pull_request: pullRequest } = decoded.value;
  const texts = [headCommit?.message, pullRequest?.title, pullRequest?.body];
  const asks = texts.some((text) => text?.toLowerCase().includes(FULL_RUN_TOKEN));
  return asks ? `${FULL_RUN_TOKEN} asked for every test` : null;
};

const short = (sha: string) => sha.slice(0, 7);

// What an .xctestrun calls the configuration of a scheme without a test plan: no need to name it.
const DEFAULT_CONFIGURATION = "Test Scheme Action";

const whatHappened = (target: PlannedTarget, repository: string) => {
  const from = target.reused;
  if (from) {
    const run = `[${from.runId}](https://github.com/${repository}/actions/runs/${from.runId})`;
    const took = `${from.tests} tests, ${Math.round(from.durationMs / 1000)} s`;
    return `reused from run ${run} (commit ${short(from.sha)}): ${took}`;
  }
  if (target.scope === "partial") return "runs some tests (not recorded: a partial run)";
  return "runs (recorded if it passes)";
};

const targetLabel = (target: PlannedTarget) => {
  const shown = target.configuration && target.configuration !== DEFAULT_CONFIGURATION;
  return `${target.target}${shown ? ` (${target.configuration})` : ""}`;
};

// One row per target and configuration.
const tableRows = (p: Plan, repository: string) => {
  const seen = new Set<string>();
  const rows: Array<string> = [];
  for (const target of p.targets) {
    const id = `${target.target}\0${target.configuration}`;
    if (seen.has(id)) continue;
    seen.add(id);
    rows.push(`| ${targetLabel(target)} | ${whatHappened(target, repository)} |`);
  }
  return rows;
};

const countTargets = (targets: ReadonlyArray<PlannedTarget>) =>
  new Set(targets.map((target) => target.target)).size;

export const markdown = (p: Plan, repository: string): string => {
  if (p.off) return `**Test cache:** off (${p.off}); passing targets are still recorded.\n`;
  if (p.targets.length === 0) return "**Test cache:** no test target runs.\n";
  const reused = countTargets(p.targets.filter((target) => target.reused));
  const head =
    p.tests === "none"
      ? "**Test cache:** every test target passed before with the same products; nothing runs."
      : `**Test cache:** ${reused} of ${countTargets(p.targets)} test targets reused.`;
  return [head, "", "| Test target | |", "| --- | --- |", ...tableRows(p, repository), ""].join(
    "\n",
  );
};
