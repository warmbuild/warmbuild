import { posix } from "node:path";
import { Array as Arr, Effect } from "effect";
import { CREATED_NAME, includesWarmbuild } from "./line.ts";
import { pbxObject } from "./pbxproj-objects.ts";
import { PROJECT_PATTERNS, readIn, tracked } from "./project-files.ts";
import { besideSpec, configNames, parseSpec, specConfigFiles } from "./xcodegen-spec.ts";

const PBXPROJ_SUFFIX = ".xcodeproj/project.pbxproj";

export type Plan =
  | {
      readonly kind: "xcconfigs";
      readonly project: string;
      readonly files: ReadonlyArray<string>;
      readonly missing: ReadonlyArray<string>;
    }
  | {
      readonly kind: "xcodegen-create";
      readonly project: string;
      readonly file: string;
      readonly configs: ReadonlyArray<string>;
    }
  | { readonly kind: "manual"; readonly project: string; readonly reason: string };

const missingInclude = (checkout: string, files: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const texts = yield* Effect.forEach(files, (file) => readIn(checkout, file));
    return files.filter((_, index) => !includesWarmbuild(texts[index]));
  });

const xcodegenPlan = Effect.fnUntraced(function* (checkout: string, specPath: string) {
  const specText = yield* readIn(checkout, specPath);
  const parsed = parseSpec(specText ?? "");
  if ("reason" in parsed) {
    const manual: Plan = { kind: "manual", project: specPath, reason: parsed.reason };
    return manual;
  }
  const files = specConfigFiles(parsed.spec, specPath);
  if (files.length) {
    const missing = yield* missingInclude(checkout, files);
    const plan: Plan = { kind: "xcconfigs", project: specPath, files, missing };
    return plan;
  }
  const created = besideSpec(specPath, CREATED_NAME);
  const createdText = yield* readIn(checkout, created);
  if (includesWarmbuild(createdText)) {
    const done: Plan = { kind: "xcconfigs", project: specPath, files: [created], missing: [] };
    return done;
  }
  const create: Plan = {
    kind: "xcodegen-create",
    project: specPath,
    file: created,
    configs: configNames(parsed.spec),
  };
  return create;
});

const objectBody = (text: string, id: string) => pbxObject(text, id)?.body;

const field = (body: string | undefined, name: string) => {
  if (!body) return undefined;
  const value = new RegExp(`\\b${name} = ("(?:[^"\\\\]|\\\\.)*"|[^;]+);`).exec(body)?.[1];
  return value?.replace(/^"|"$/g, "");
};

const firstWord = (text: string | undefined) => text?.trim().split(" ")[0];

const PROJECT_OBJECT = /\n\s*([0-9A-F]{24})(?: \/\*[^*]*\*\/)? = \{\s*isa = PBXProject;/;
const OBJECT_ID = /[0-9A-F]{24}/g;

const projectConfigurations = (text: string) => {
  const projectId = PROJECT_OBJECT.exec(text)?.[1];
  const list = field(objectBody(text, projectId ?? "-"), "buildConfigurationList");
  const listBody = objectBody(text, firstWord(list) ?? "-") ?? "";
  const ids = /buildConfigurations = \(([^)]*)\)/.exec(listBody)?.[1] ?? "";
  return ids.match(OBJECT_ID) ?? [];
};

// Group paths are not resolved: the tracked xcconfig below the project whose path ends with the
// recorded one, when there is exactly one.
const baseXcconfig = (
  text: string,
  configurationId: string,
  projectDir: string,
  xcconfigs: ReadonlyArray<string>,
) => {
  const reference = firstWord(
    field(objectBody(text, configurationId), "baseConfigurationReference"),
  );
  const path = reference ? field(objectBody(text, reference), "path") : undefined;
  if (!path) return undefined;
  const name = path.replace(/^\.\//, "");
  const belowProject = (file: string) => projectDir === "." || file.startsWith(`${projectDir}/`);
  const matches = (file: string) => file === name || file.endsWith(`/${name}`);
  const found = xcconfigs.filter((file) => belowProject(file) && matches(file));
  return found.length === 1 ? found[0] : undefined;
};

const pbxprojPlan = Effect.fnUntraced(function* (
  checkout: string,
  projectPath: string,
  xcconfigs: ReadonlyArray<string>,
) {
  const projectText = yield* readIn(checkout, projectPath);
  const text = projectText ?? "";
  const projectDir = posix.dirname(posix.dirname(projectPath));
  const bases = projectConfigurations(text).map((id) =>
    baseXcconfig(text, id, projectDir, xcconfigs),
  );
  const files = Arr.dedupe(bases.filter((base) => base !== undefined));
  const unbased = bases.some((base) => base === undefined);
  if (files.length === 0 || unbased) {
    const reason =
      files.length === 0
        ? "its configurations have no base xcconfig"
        : "some of its configurations have no base xcconfig this could find";
    const manual: Plan = { kind: "manual", project: projectPath, reason };
    return manual;
  }
  const missing = yield* missingInclude(checkout, files);
  const plan: Plan = { kind: "xcconfigs", project: projectPath, files, missing };
  return plan;
});

const isSpec = (path: string) => posix.basename(path) === "project.yml";

export const includePlans = Effect.fn("includePlans")(function* (checkout: string) {
  const files = yield* tracked(checkout, [...PROJECT_PATTERNS, "*.xcconfig"]);
  const xcconfigs = files.filter((file) => file.endsWith(".xcconfig"));
  const specs = files.filter(isSpec);
  const generated = new Set(specs.map((spec) => posix.dirname(spec)));
  const plainProjects = files.filter(
    (file) => file.endsWith(PBXPROJ_SUFFIX) && !generated.has(posix.dirname(posix.dirname(file))),
  );
  const specPlans = yield* Effect.forEach(specs, (spec) => xcodegenPlan(checkout, spec));
  const projectPlans = yield* Effect.forEach(plainProjects, (project) =>
    pbxprojPlan(checkout, project, xcconfigs),
  );
  return [...specPlans, ...projectPlans];
});

export const planDone = (plan: Plan) => plan.kind === "xcconfigs" && plan.missing.length === 0;
