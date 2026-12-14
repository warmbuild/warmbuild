import { createHash } from "node:crypto";
import { basename } from "node:path";
import { Effect } from "effect";
import { exists } from "@warmbuild/core/files";
import { treeHash } from "./products/products.ts";
import type { TestTarget } from "./xctestrun-targets.ts";

export const KEY_VERSION = 1;

export interface Destination {
  readonly description: string;
  readonly key: string;
}

export interface KeyInputs {
  readonly xcode: string;
  readonly destination: Destination;
  readonly env: Readonly<Record<string, string>>;
  readonly extra: string;
  readonly workspace?: string;
}

export interface KeyedTarget extends TestTarget {
  readonly key: string;
  readonly productHashes: ReadonlyArray<readonly [string, string]>;
}

const HOSTED_TEST_BUNDLE = /(^|\/)PlugIns\/[^/]+\.xctest$/;

const testBundlesOfOtherTargets = (own: string) => (relative: string) =>
  HOSTED_TEST_BUNDLE.test(relative) && basename(relative) !== `${own}.xctest`;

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
    const present = yield* exists(product);
    if (!present) return [relative, "missing"] as const;
    const tree = yield* treeHash(product, {
      skip: testBundlesOfOtherTargets(target.bundle),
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

export const testRunnerEnv = (
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(env).filter(
      (entry): entry is [string, string] =>
        entry[0].startsWith(TEST_RUNNER_PREFIX) && typeof entry[1] === "string",
    ),
  );
