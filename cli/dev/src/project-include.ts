import { join, posix } from "node:path";
import { Array as Arr, Clock, Effect, Order } from "effect";
import { parse as parseYaml } from "yaml";
import { INSTALLED_SETTING } from "./dev.ts";
import { exists, readTextIfPresent, writeAtomic, writeIfChanged } from "@warmbuild/core/files";
import { outputIfSucceeds } from "@warmbuild/core/run-command";

// One committed line in a project's own xcconfig brings the cache to that project's own targets
// without XCODE_XCCONFIG_FILE (not to Swift package targets: packageDependencies):
//
//   #include? "warmbuild.local.xcconfig"
//
// Xcode reads an xcconfig `#include` path literally (relative to the including file), so a path in
// the home directory cannot be named there for every developer. Instead `warmbuild start` and the
// daemon write `warmbuild.local.xcconfig` beside each including file in every linked worktree; it
// includes this Mac's ~/.warmbuild/warmbuild.xcconfig by its absolute path, and git ignores it
// (.git/info/exclude). Both includes are optional (`#include?`), so a Mac without Warmbuild, a
// fresh clone, or a removed ~/.warmbuild builds exactly as before.

export const LOCAL_NAME = "warmbuild.local.xcconfig";
export const INCLUDE_LINE = `#include? "${LOCAL_NAME}"`;
const INCLUDE_BLOCK =
  `\n// Warmbuild compilation cache, on Macs that run it (warmbuild start writes ${LOCAL_NAME}; ` +
  `elsewhere nothing changes).\n${INCLUDE_LINE}\n`;
// The file created for an XcodeGen project that has no xcconfig of its own.
export const CREATED_NAME = "Warmbuild.xcconfig";

const SKIP = new Set([
  ".git",
  "node_modules",
  "DerivedData",
  ".build",
  "build",
  "Pods",
  "Carthage",
  ".swiftpm",
  ".worktrees",
  ".claude",
  ".herdr",
]);

// git answers from local files; one stuck on a stale lock must not stall `start` or the daemon.
const GIT_TIMEOUT = "10 seconds";
// The daemon calls syncLinkedIncludes on every scan; each worktree is looked at this often.
const INCLUDE_SCAN_MAX_AGE_MS = 5 * 60_000;
// `packagesNote` names this many packages, then counts the rest.
const NAMED_PACKAGES = 6;

const PROJECT_PATTERNS = ["*project.yml", "*.xcodeproj/project.pbxproj"];
const PBXPROJ_SUFFIX = ".xcodeproj/project.pbxproj";

const git = (dir: string, args: ReadonlyArray<string>) =>
  outputIfSucceeds("git", ["-C", dir, ...args], { timeout: GIT_TIMEOUT });

const skipped = (relativePath: string) => relativePath.split("/").some((part) => SKIP.has(part));

// Files matching `patterns`, also those not committed yet (a Warmbuild.xcconfig just created),
// not ignored ones.
const tracked = (checkout: string, patterns: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const args = [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      ...patterns,
    ];
    const output = yield* git(checkout, args);
    return (output ?? "").split("\0").filter((path) => path !== "" && !skipped(path));
  });

const readIn = (checkout: string, relativePath: string) =>
  readTextIfPresent(join(checkout, relativePath));

const INCLUDES_WARMBUILD = /^\s*#include\??\s*"([^"]*\/)?warmbuild\.local\.xcconfig"/m;

export const includesWarmbuild = (text: string | undefined) =>
  text !== undefined && INCLUDES_WARMBUILD.test(text);

// How one project gets the line.
export type Plan =
  // These xcconfigs (relative to the checkout) are the project's base configurations; each gets
  // the line.
  | {
      readonly kind: "xcconfigs";
      readonly project: string;
      readonly files: ReadonlyArray<string>;
      readonly missing: ReadonlyArray<string>;
    }
  // An XcodeGen project without project-level configFiles: create Warmbuild.xcconfig beside
  // project.yml and name it there for these configurations.
  | {
      readonly kind: "xcodegen-create";
      readonly project: string;
      readonly file: string;
      readonly configs: ReadonlyArray<string>;
    }
  // A plain .xcodeproj without a base xcconfig: done by hand in Xcode.
  | { readonly kind: "manual"; readonly project: string; readonly reason: string };

type Spec = Record<string, unknown>;

const isMapping = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

// XcodeGen's default configurations when the spec names none.
const DEFAULT_CONFIGS = ["Debug", "Release"];

const configNames = (spec: Spec) => {
  const names = isMapping(spec.configs) ? Object.keys(spec.configs) : [];
  return names.length ? names : DEFAULT_CONFIGS;
};

const parseSpec = (text: string): { readonly spec: Spec } | { readonly reason: string } => {
  try {
    const parsed = parseYaml(text) as unknown;
    if (!isMapping(parsed)) return { reason: "project.yml is not a mapping" };
    return { spec: parsed };
  } catch {
    return { reason: "project.yml does not parse" };
  }
};

// A path in project.yml, relative to the checkout.
const besideSpec = (specPath: string, path: string) => {
  const dir = posix.dirname(specPath);
  return posix.normalize(dir === "." ? path : `${dir}/${path}`);
};

// Whether a normalized path relative to the checkout stays inside it.
const insideCheckout = (path: string) =>
  !posix.isAbsolute(path) && path !== ".." && !path.startsWith("../");

// The project-level configFiles of a spec, relative to the checkout.
const specConfigFiles = (spec: Spec, specPath: string) => {
  if (!isMapping(spec.configFiles)) return [];
  const paths = Object.values(spec.configFiles).filter(
    (value): value is string => typeof value === "string",
  );
  // Only files inside the checkout: a project.yml must not get another file of the user's
  // rewritten.
  return Arr.dedupe(paths.map((path) => besideSpec(specPath, path))).filter(insideCheckout);
};

// The files among `files` that do not include the line yet.
const missingInclude = (checkout: string, files: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const texts = yield* Effect.forEach(files, (file) => readIn(checkout, file));
    return files.filter((_, index) => !includesWarmbuild(texts[index]));
  });

const xcodegenPlan = (checkout: string, specPath: string) =>
  Effect.gen(function* () {
    const parsed = parseSpec((yield* readIn(checkout, specPath)) ?? "");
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
    if (includesWarmbuild(yield* readIn(checkout, created))) {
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

// The offset of the `}` that closes the brace at `open`, braces balanced.
const closingBrace = (text: string, open: number) => {
  let depth = 0;
  for (let index = open; index < text.length; index++) {
    if (text[index] === "{") depth += 1;
    if (text[index] === "}") depth -= 1;
    if (text[index] === "}" && depth === 0) return index;
  }
  return undefined;
};

// The body of one object in a project.pbxproj (`ID … = { … };`).
const objectBody = (text: string, id: string) => {
  const start = new RegExp(`\\n\\s*${id}(?: /\\*[^*]*\\*/)? = \\{`).exec(text);
  if (!start) return undefined;
  const bodyStart = start.index + start[0].length;
  const close = closingBrace(text, bodyStart - 1);
  return close === undefined ? undefined : text.slice(bodyStart, close);
};

const field = (body: string | undefined, name: string) => {
  if (!body) return undefined;
  const value = new RegExp(`\\b${name} = ("(?:[^"\\\\]|\\\\.)*"|[^;]+);`).exec(body)?.[1];
  return value?.replace(/^"|"$/g, "");
};

const firstWord = (text: string | undefined) => text?.trim().split(" ")[0];

const PROJECT_OBJECT = /\n\s*([0-9A-F]{24})(?: \/\*[^*]*\*\/)? = \{\s*isa = PBXProject;/;
const OBJECT_ID = /[0-9A-F]{24}/g;

// The ids of the project's own build configurations.
const projectConfigurations = (text: string) => {
  const projectId = PROJECT_OBJECT.exec(text)?.[1];
  const list = field(objectBody(text, projectId ?? "-"), "buildConfigurationList");
  const listBody = objectBody(text, firstWord(list) ?? "-") ?? "";
  const ids = /buildConfigurations = \(([^)]*)\)/.exec(listBody)?.[1] ?? "";
  return ids.match(OBJECT_ID) ?? [];
};

// The tracked xcconfig a configuration is based on. Group paths are not resolved: the tracked
// xcconfig below the project whose path ends with the recorded one, when there is exactly one.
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

// The xcconfigs a plain project's own build configurations are based on, found among the tracked
// files by the path the project records.
const pbxprojPlan = (checkout: string, projectPath: string, xcconfigs: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const text = (yield* readIn(checkout, projectPath)) ?? "";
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
    // Not a spec this can read.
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

// The packages one file declares or depends on.
export const packagesIn = (relativePath: string, text: string): Array<string> => {
  if (posix.basename(relativePath) === "project.yml") return specPackages(text);
  if (relativePath.endsWith("project.pbxproj")) return referencedPackages(text);
  return [manifestPackage(relativePath, text)];
};

// What the include cannot reach. Xcode builds a Swift package's targets (local or remote) in a
// project of their own, which never reads the app project's base xcconfig: they use the cache only
// through XCODE_XCCONFIG_FILE (or command-line settings). The names of the packages the checkout's
// projects build from: XcodeGen `packages:`, package references in a project file, and tracked
// Package.swift manifests.
export const packageDependencies = Effect.fn("packageDependencies")(function* (checkout: string) {
  const files = yield* tracked(checkout, [...PROJECT_PATTERNS, "*Package.swift"]);
  const names = yield* Effect.forEach(files, (file) =>
    Effect.map(readIn(checkout, file), (text) => packagesIn(file, text ?? "")),
  );
  return Arr.sort(Arr.dedupe(names.flat()), Order.String);
});

// Build settings set in a project or its targets win over the project's base xcconfig, so these
// names, set there, replace what the include sets (XCODE_XCCONFIG_FILE wins over them instead).
const CACHE_SETTING = new RegExp(
  '^\\s*"?(COMPILATION_CACHE_[A-Z_]+|(?:SWIFT|CLANG)_[A-Z_]*PREFIX_MAPPINGS?|' +
    'CLANG_MODULES_BUILD_SESSION_FILE)"?\\s*[:=]',
  "gm",
);

export interface Override {
  readonly file: string;
  readonly names: ReadonlyArray<string>;
}

const overriddenSettings = (text: string) =>
  Arr.sort(Arr.dedupe([...text.matchAll(CACHE_SETTING)].map((match) => match[1]!)), Order.String);

export const cacheOverrides = Effect.fn("cacheOverrides")(function* (checkout: string) {
  const files = yield* tracked(checkout, PROJECT_PATTERNS);
  const overrides = yield* Effect.forEach(files, (file) =>
    Effect.map(
      readIn(checkout, file),
      (text): Override => ({
        file,
        names: overriddenSettings(text ?? ""),
      }),
    ),
  );
  return overrides.filter((override) => override.names.length > 0);
});

// Overrides that keep caching through the server working: another on-disk folder, or a switch
// that stays on. Anything else (the plugin, the socket, the prefix maps) costs hits.
const HARMLESS = new Set(["COMPILATION_CACHE_CAS_PATH", "COMPILATION_CACHE_ENABLE_CACHING"]);

export const harmfulOverrides = (overrides: ReadonlyArray<Override>) =>
  overrides.flatMap((override) => {
    const names = override.names.filter((name) => !HARMLESS.has(name));
    return names.length ? [{ file: override.file, names }] : [];
  });

// The checkout's Xcode projects: XcodeGen specs and project files, tracked or new, not ignored.
export const projectFiles = Effect.fn("projectFiles")(function* (checkout: string) {
  return yield* tracked(checkout, PROJECT_PATTERNS);
});

const isSpec = (path: string) => posix.basename(path) === "project.yml";

// One plan per Xcode project of the checkout: XcodeGen's project.yml, or a tracked .xcodeproj
// that no project.yml generates. Swift packages have no xcconfig (packageDependencies).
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

// `block` after `text`, on a line of its own.
const appended = (text: string, block: string) =>
  `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}${block}`;

const YAML_PLAIN_KEY = /^[A-Za-z0-9_ -]+$/;

const configFilesBlock = (configs: ReadonlyArray<string>) => {
  const lines = configs.map(
    (config) =>
      `  ${YAML_PLAIN_KEY.test(config) ? config : JSON.stringify(config)}: ${CREATED_NAME}`,
  );
  return `configFiles:\n${lines.join("\n")}\n`;
};

const writeFile = (path: string, text: string) => writeAtomic(path, text).pipe(Effect.orDie);

const addToXcconfig = (checkout: string, file: string) =>
  Effect.gen(function* () {
    const text = (yield* readIn(checkout, file)) ?? "";
    yield* writeFile(join(checkout, file), appended(text, INCLUDE_BLOCK));
  });

const createForXcodegen = (checkout: string, plan: Extract<Plan, { kind: "xcodegen-create" }>) =>
  Effect.gen(function* () {
    yield* writeFile(
      join(checkout, plan.file),
      `// The project's base configuration (project.yml configFiles).\n${INCLUDE_BLOCK}`,
    );
    // Appended as text so the rest of project.yml keeps its formatting and comments.
    const text = (yield* readIn(checkout, plan.project)) ?? "";
    yield* writeFile(join(checkout, plan.project), appended(text, configFilesBlock(plan.configs)));
  });

const applyPlan = (checkout: string, plan: Plan) =>
  Effect.gen(function* () {
    if (plan.kind === "xcconfigs") {
      yield* Effect.forEach(plan.missing, (file) => addToXcconfig(checkout, file));
      return [...plan.missing];
    }
    if (plan.kind === "xcodegen-create") {
      yield* createForXcodegen(checkout, plan);
      return [plan.file, plan.project];
    }
    return [];
  });

// Adds the line; returns the files changed (relative to the checkout).
export const applyPlans = Effect.fn("applyPlans")(function* (
  checkout: string,
  plans: ReadonlyArray<Plan>,
) {
  const changed = yield* Effect.forEach(plans, (plan) => applyPlan(checkout, plan));
  return changed.flat();
});

export const localText = (xcconfig: string) =>
  "// Written by warmbuild on this Mac (git ignores it): the cache settings, while Warmbuild " +
  `runs.\n#include? "${xcconfig}"\n${INSTALLED_SETTING}\n`;

const IGNORE_ENTRIES = new Set([LOCAL_NAME, `/${LOCAL_NAME}`, `**/${LOCAL_NAME}`]);

const ignoresLocal = (exclude: string) =>
  exclude.split("\n").some((line) => IGNORE_ENTRIES.has(line.trim()));

// Keeps git from listing the local files, in every worktree of the repository.
const ignoreLocal = (checkout: string) =>
  Effect.gen(function* () {
    const output = yield* git(checkout, [
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
    ]);
    const common = output?.trim();
    if (!common) return;
    const excludePath = join(common, "info", "exclude");
    const text = (yield* readTextIfPresent(excludePath)) ?? "";
    if (ignoresLocal(text)) return;
    yield* writeFile(excludePath, appended(text, `# Warmbuild's per-Mac include\n${LOCAL_NAME}\n`));
  });

// Writes warmbuild.local.xcconfig beside every xcconfig of the checkout that includes it. Returns
// the including files (relative to the checkout).
export const syncLocalIncludes = Effect.fn("syncLocalIncludes")(function* (
  checkout: string,
  xcconfig: string,
) {
  const xcconfigs = yield* tracked(checkout, ["*.xcconfig"]);
  const texts = yield* Effect.forEach(xcconfigs, (file) => readIn(checkout, file));
  const including = xcconfigs.filter((_, index) => includesWarmbuild(texts[index]));
  if (including.length === 0) return [];
  yield* ignoreLocal(checkout);
  const text = localText(xcconfig);
  yield* Effect.forEach(including, (file) =>
    writeIfChanged(join(checkout, posix.dirname(file), LOCAL_NAME), text).pipe(Effect.orDie),
  );
  return including;
});

// Per worktree, at most every `maxAgeMs`: the daemon calls it on every scan.
export type IncludeScans = Map<string, number>;

const scanDue = (scans: IncludeScans, worktree: string, now: number, maxAgeMs: number) => {
  const at = scans.get(worktree);
  return at === undefined || now - at >= maxAgeMs;
};

const syncWorktree = (worktree: string, xcconfig: string) =>
  Effect.gen(function* () {
    if (yield* exists(worktree)) yield* syncLocalIncludes(worktree, xcconfig);
  });

export const syncLinkedIncludes = Effect.fn("syncLinkedIncludes")(function* (
  worktrees: ReadonlyArray<string>,
  xcconfig: string,
  scans: IncludeScans,
  maxAgeMs: number = INCLUDE_SCAN_MAX_AGE_MS,
) {
  const now = yield* Clock.currentTimeMillis;
  const due = worktrees.filter((worktree) => scanDue(scans, worktree, now, maxAgeMs));
  for (const worktree of due) scans.set(worktree, now);
  yield* Effect.forEach(due, (worktree) => syncWorktree(worktree, xcconfig));
  for (const worktree of [...scans.keys()]) {
    if (!worktrees.includes(worktree)) scans.delete(worktree);
  }
});

export interface IncludeState {
  // Every project of the checkout and how it gets the line.
  readonly plans: ReadonlyArray<Plan>;
  // Projects the line can be added to automatically, not done yet.
  readonly todo: ReadonlyArray<Plan>;
  // Plain projects without a base xcconfig: by hand in Xcode.
  readonly manual: ReadonlyArray<Plan>;
  // Files changed by this call (with `add`), relative to the checkout.
  readonly changed: ReadonlyArray<string>;
  // The xcconfigs that include warmbuild.local.xcconfig now (each has its local file).
  readonly including: ReadonlyArray<string>;
  // Swift packages the projects build from: the include does not reach their targets.
  readonly packages: ReadonlyArray<string>;
  // Project or target settings that win over the include.
  readonly overrides: ReadonlyArray<Override>;
}

const todoOf = (plans: ReadonlyArray<Plan>) =>
  plans.filter((plan) => !planDone(plan) && plan.kind !== "manual");

// The one entry point for the project's include line: finds how each project of `checkout` gets
// it, adds it when `add` is set, and writes the per-Mac warmbuild.local.xcconfig (pointing at
// `xcconfig`) beside every including file. Anything that needs the line (start, doctor, other
// setup steps) calls this.
export const ensureProjectInclude = Effect.fn("ensureProjectInclude")(function* (
  checkout: string,
  xcconfig: string,
  options: { readonly add: boolean },
) {
  const found = yield* includePlans(checkout);
  const toAdd = options.add ? todoOf(found) : [];
  const changed = yield* applyPlans(checkout, toAdd);
  const plans = toAdd.length ? yield* includePlans(checkout) : found;
  const state: IncludeState = {
    plans,
    todo: todoOf(plans),
    manual: plans.filter((plan) => plan.kind === "manual"),
    changed,
    including: yield* syncLocalIncludes(checkout, xcconfig),
    packages: yield* packageDependencies(checkout),
    overrides: yield* cacheOverrides(checkout),
  };
  return state;
});

const packageList = (packages: ReadonlyArray<string>) =>
  packages.length > NAMED_PACKAGES
    ? `${packages.slice(0, NAMED_PACKAGES).join(", ")} and ${packages.length - NAMED_PACKAGES} more`
    : packages.join(", ");

// One line on what the include covers, for start, init and doctor.
export const packagesNote = (packages: ReadonlyArray<string>, xcconfig: string) =>
  `Swift packages (${packageList(packages)}) build in projects of their own, which never read ` +
  "the project's xcconfig: their targets use the cache only with " +
  `XCODE_XCCONFIG_FILE="${xcconfig}".`;

export const describePlan = (plan: Plan) => {
  if (plan.kind === "xcconfigs") return plan.missing.join(", ");
  if (plan.kind === "xcodegen-create")
    return `${plan.file} (new) and configFiles in ${plan.project}`;
  return plan.project;
};
