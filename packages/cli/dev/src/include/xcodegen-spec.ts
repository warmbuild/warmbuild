import { posix } from "node:path";
import { Array as Arr, Predicate, Result } from "effect";
import { parse as parseYaml } from "yaml";

export type Spec = Record<string, unknown>;

const DEFAULT_CONFIGS = ["Debug", "Release"];

export const configNames = (spec: Spec) => {
  const names = Predicate.isObject(spec.configs) ? Object.keys(spec.configs) : [];
  return names.length ? names : DEFAULT_CONFIGS;
};

export const parseSpec = (text: string): { readonly spec: Spec } | { readonly reason: string } => {
  const parsed = Result.try((): unknown => parseYaml(text));
  if (Result.isFailure(parsed)) return { reason: "project.yml does not parse" };
  if (!Predicate.isObject(parsed.success)) return { reason: "project.yml is not a mapping" };
  return { spec: parsed.success };
};

export const besideSpec = (specPath: string, path: string) => {
  const dir = posix.dirname(specPath);
  return posix.normalize(dir === "." ? path : `${dir}/${path}`);
};

const insideCheckout = (path: string) =>
  !posix.isAbsolute(path) && path !== ".." && !path.startsWith("../");

// Only files inside the checkout: a project.yml must not get another file of the user's
// rewritten.
export const specConfigFiles = (spec: Spec, specPath: string) => {
  if (!Predicate.isObject(spec.configFiles)) return [];
  const paths = Object.values(spec.configFiles).filter(
    (value): value is string => typeof value === "string",
  );
  return Arr.dedupe(paths.map((path) => besideSpec(specPath, path))).filter(insideCheckout);
};
