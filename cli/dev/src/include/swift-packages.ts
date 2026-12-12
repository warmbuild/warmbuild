import { posix } from "node:path";
import { Array as Arr, Effect, Order } from "effect";
import { parse as parseYaml } from "yaml";
import { PROJECT_PATTERNS, readIn, tracked } from "./project-files.ts";
import { isMapping } from "./xcodegen-spec.ts";

const NAMED_PACKAGES = 6;

const PACKAGE_REFERENCE = new RegExp(
  "isa = (?:XCLocalSwiftPackageReference|XCRemoteSwiftPackageReference);" +
    '[^}]*?(?:relativePath|repositoryURL) = "?([^";]+)"?;',
  "g",
);
const PACKAGE_NAME = /Package\s*\(\s*name\s*:\s*"([^"]+)"/;

const specPackages = (text: string) => {
  try {
    const spec = parseYaml(text) as { packages?: unknown } | null;
    return spec && isMapping(spec.packages) ? Object.keys(spec.packages) : [];
  } catch {
    return [];
  }
};

const referencedPackages = (text: string) =>
  [...text.matchAll(PACKAGE_REFERENCE)].map((match) =>
    posix.basename(match[1]!.replace(/\.git$/, "").replace(/\/$/, "")),
  );

const manifestPackage = (manifestPath: string, text: string) => {
  const dir = posix.dirname(manifestPath);
  const fallback = dir === "." ? "Package.swift" : posix.basename(dir);
  return PACKAGE_NAME.exec(text)?.[1] ?? fallback;
};

export const packagesIn = (relativePath: string, text: string): Array<string> => {
  if (posix.basename(relativePath) === "project.yml") return specPackages(text);
  if (relativePath.endsWith("project.pbxproj")) return referencedPackages(text);
  return [manifestPackage(relativePath, text)];
};

export const packageDependencies = Effect.fn("packageDependencies")(function* (checkout: string) {
  const files = yield* tracked(checkout, [...PROJECT_PATTERNS, "*Package.swift"]);
  const names = yield* Effect.forEach(files, (file) =>
    Effect.map(readIn(checkout, file), (text) => packagesIn(file, text ?? "")),
  );
  return Arr.sort(Arr.dedupe(names.flat()), Order.String);
});

const packageList = (packages: ReadonlyArray<string>) =>
  packages.length > NAMED_PACKAGES
    ? `${packages.slice(0, NAMED_PACKAGES).join(", ")} and ${packages.length - NAMED_PACKAGES} more`
    : packages.join(", ");

export const packagesNote = (packages: ReadonlyArray<string>, xcconfig: string) =>
  `Swift packages (${packageList(packages)}) build in projects of their own, which never read ` +
  "the project's xcconfig: their targets use the cache only with " +
  `XCODE_XCCONFIG_FILE="${xcconfig}".`;
