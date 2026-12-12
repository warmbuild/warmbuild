import { basename, dirname } from "node:path";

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
  readonly bundle: string;
  readonly ui: boolean;
  readonly products: ReadonlyArray<string>;
  readonly settings: unknown;
}

const PATH_KEYS = new Set([
  "DependentProductPaths",
  "TestBundlePath",
  "TestHostPath",
  "UITargetAppPath",
]);

const RANDOMLY_SUFFIXED_CRYPTEX_MOUNT =
  /(\/var\/run\/com\.apple\.security\.cryptexd\/mnt\/[^/:]+?)\.[A-Za-z0-9]{6}(?=\/)/g;

type Placeholders = ReadonlyArray<readonly [string, string]>;

const replacePaths = (value: unknown, placeholders: Placeholders): unknown => {
  if (typeof value === "string") {
    const replaced = placeholders.reduce((text, [dir, name]) => text.split(dir).join(name), value);
    return replaced.replace(RANDOMLY_SUFFIXED_CRYPTEX_MOUNT, "$1");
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

const configurationsOfFormat2 = (configurations: Array<unknown>): Array<Configuration> =>
  (configurations as Array<{ Name?: string; TestTargets?: Array<XctestrunTarget> }>).map((c) => ({
    name: c.Name ?? "",
    targets: c.TestTargets ?? [],
  }));

const configurationOfFormat1 = (xctestrun: Record<string, unknown>): Configuration => {
  const targets = Object.entries(xctestrun)
    .filter(isTargetEntry)
    .map(([key, value]) => ({ BlueprintName: key, ...(value as XctestrunTarget) }));
  return { name: "", targets };
};

const configurationsOf = (xctestrun: Record<string, unknown>): Array<Configuration> => {
  if (Array.isArray(xctestrun.TestConfigurations)) {
    return configurationsOfFormat2(xctestrun.TestConfigurations);
  }
  return [configurationOfFormat1(xctestrun)];
};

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
