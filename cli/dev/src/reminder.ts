import { createHash } from "node:crypto";
import { join, posix } from "node:path";
import { Effect } from "effect";
import { isMap, isSeq, parseDocument, type YAMLMap } from "yaml";
import { readTextIfPresent, writeAtomic } from "@warmbuild/core/files";
import { projectFiles } from "./project-include.ts";

// A build step the repository owner commits once (`warmbuild init`), so nobody has to remember the
// CLI: on a Mac without Warmbuild, each build of the app shows one Xcode warning with the install
// line. It reads one build setting that Warmbuild's xcconfigs set (WARMBUILD_INSTALLED, Dev.ts),
// so it touches no file (user script sandboxing is fine), downloads and runs nothing, never fails
// the build, takes a few milliseconds of /bin/sh, and says nothing where Warmbuild is installed
// (running or stopped) or on CI.

export const STEP_NAME = "Warmbuild";
const MARKER = "WARMBUILD_INSTALLED";

export const reminderScript = (web: string) =>
  [
    `# Warmbuild (${web}): on a Mac without it, one warning with the install line. ` +
      "Never fails the build.",
    `[ "\${${MARKER}:-}" = YES ] || [ -n "\${CI:-}" ] || ` +
      `echo "warning: Builds can reuse CI's compiled code: curl -fsSL ${web}/install.sh | sh"`,
    "",
  ].join("\n");

export type ReminderPlan =
  | { readonly kind: "done"; readonly project: string; readonly target: string }
  | { readonly kind: "add"; readonly project: string; readonly target: string }
  | { readonly kind: "manual"; readonly project: string; readonly reason: string };

// ---- XcodeGen (project.yml): a preBuildScripts entry on the first application target.

const APP_TYPES = /^application(\.|$)/;
const NO_TARGETS =
  "project.yml lists no targets of its own (included files or templates: add the step by hand)";

const yamlTargets = (text: string) => {
  const document = parseDocument(text, { keepSourceTokens: true });
  if (document.errors.length) return { error: "project.yml does not parse" } as const;
  const targets = document.get("targets");
  if (!isMap(targets) || targets.items.length === 0) return { error: NO_TARGETS } as const;
  return { targets } as const;
};

interface YamlTarget {
  readonly name: string;
  readonly value: unknown;
}

const targetEntries = (targets: YAMLMap): Array<YamlTarget> =>
  targets.items.map((pair) => ({
    name: String((pair.key as { value?: unknown })?.value ?? pair.key),
    value: pair.value,
  }));

const hasStep = (target: YamlTarget) =>
  isMap(target.value) && JSON.stringify(target.value.toJSON()).includes(MARKER);

const isApp = (target: YamlTarget) =>
  isMap(target.value) && APP_TYPES.test(String(target.value.get("type") ?? ""));

// Where a project.yml gets the step: the target that has it, else the first application target,
// else the first target.
export const yamlPlan = (specPath: string, text: string | undefined): ReminderPlan => {
  if (text === undefined) {
    return { kind: "manual", project: specPath, reason: "project.yml cannot be read" };
  }
  const found = yamlTargets(text);
  if ("error" in found) return { kind: "manual", project: specPath, reason: found.error };
  const entries = targetEntries(found.targets);
  const withStep = entries.find(hasStep);
  if (withStep) return { kind: "done", project: specPath, target: withStep.name };
  const app = entries.find(isApp) ?? entries.find((entry) => isMap(entry.value));
  if (!app) {
    return { kind: "manual", project: specPath, reason: "no target in project.yml is a mapping" };
  }
  return { kind: "add", project: specPath, target: app.name };
};

const column = (text: string, offset: number) => offset - (text.lastIndexOf("\n", offset - 1) + 1);

// The offset after the line a node's content ends on.
const lineEnd = (text: string, offset: number) => {
  if (offset > 0 && text[offset - 1] === "\n") return offset;
  const newline = text.indexOf("\n", offset);
  return newline < 0 ? text.length : newline + 1;
};

type Ranged = { readonly range?: [number, number, number] | null } | null | undefined;

interface Insertion {
  // Where the step goes, its list item's indentation, and the `preBuildScripts:` key when the
  // target has none yet.
  readonly at: number;
  readonly itemIndent: string;
  readonly head: string;
}

// After the target's last line with a new preBuildScripts key, or after its block-style list.
const insertionPoint = (text: string, target: YAMLMap): Insertion | undefined => {
  const firstKey = target.items[0]!.key as Ranged;
  if (!firstKey?.range || !target.range) return undefined;
  const indent = " ".repeat(column(text, firstKey.range[0]));
  const scripts = target.get("preBuildScripts", true);
  if (scripts === undefined) {
    return {
      at: lineEnd(text, target.range[1]),
      itemIndent: `${indent}  `,
      head: `${indent}preBuildScripts:\n`,
    };
  }
  const blockList = isSeq(scripts) && !scripts.flow && scripts.range && scripts.items.length > 0;
  if (!blockList) return undefined;
  const first = scripts.items[0] as Ranged;
  if (!first?.range) return undefined;
  return {
    at: lineEnd(text, scripts.range![1]),
    itemIndent: " ".repeat(Math.max(0, column(text, first.range[0]) - 2)),
    head: "",
  };
};

const stepBlock = (insertion: Insertion, web: string) => {
  const { itemIndent } = insertion;
  const body = reminderScript(web)
    .trimEnd()
    .split("\n")
    .map((line) => `${itemIndent}    ${line}`)
    .join("\n");
  return (
    `${insertion.head}${itemIndent}- name: ${STEP_NAME}\n${itemIndent}  script: |\n${body}\n` +
    `${itemIndent}  basedOnDependencyAnalysis: false\n${itemIndent}  showEnvVars: false\n`
  );
};

type SpecJson = { targets: Record<string, Record<string, unknown>> };

// The edited text parses to the same document plus exactly this step.
const addsOnlyTheStep = (before: string, after: string, target: string, web: string) => {
  const original = parseDocument(before).toJSON() as SpecJson;
  const edited = parseDocument(after).toJSON() as SpecJson | null;
  const steps = edited?.targets?.[target]?.preBuildScripts as
    | Array<Record<string, unknown>>
    | undefined;
  const added = steps?.at(-1);
  if (!edited || !added || added.name !== STEP_NAME || added.script !== reminderScript(web)) {
    return false;
  }
  const expected = structuredClone(original);
  const old = (expected.targets[target]!.preBuildScripts as Array<unknown> | undefined) ?? [];
  expected.targets[target]!.preBuildScripts = [...old, added];
  return JSON.stringify(edited) === JSON.stringify(expected);
};

// Inserted as text, so the rest of project.yml keeps its formatting and comments; the result is
// parsed back and must differ only by the new step, or nothing is written (undefined).
export const yamlWithStep = (text: string, target: string, web: string) => {
  const found = yamlTargets(text);
  if ("error" in found) return undefined;
  const targetMap = found.targets.get(target, true);
  if (!isMap(targetMap) || targetMap.flow || !targetMap.range) return undefined;
  if (targetMap.items.length === 0) return undefined;
  const insertion = insertionPoint(text, targetMap);
  if (!insertion) return undefined;
  const { at } = insertion;
  const separator = at > 0 && text[at - 1] !== "\n" ? "\n" : "";
  const next = `${text.slice(0, at)}${separator}${stepBlock(insertion, web)}${text.slice(at)}`;
  return addsOnlyTheStep(text, next, target, web) ? next : undefined;
};

// ---- A plain .xcodeproj: a PBXShellScriptBuildPhase first in the first application target.

interface PbxObject {
  // Where the body starts (after `{`) and the offset of the closing `}`.
  readonly open: number;
  readonly close: number;
  readonly body: string;
}

const closingBrace = (text: string, open: number) => {
  let depth = 0;
  for (let index = open; index < text.length; index++) {
    if (text[index] === "{") depth += 1;
    if (text[index] === "}") depth -= 1;
    if (text[index] === "}" && depth === 0) return index;
  }
  return undefined;
};

const objectBody = (text: string, id: string): PbxObject | undefined => {
  const start = new RegExp(`\\n\\s*${id}(?: /\\*[^*]*\\*/)? = \\{`).exec(text);
  if (!start) return undefined;
  const open = start.index + start[0].length;
  const close = closingBrace(text, open - 1);
  return close === undefined ? undefined : { open, close, body: text.slice(open, close) };
};

const NATIVE_TARGET = /\n\s*([0-9A-F]{24})(?: \/\*[^*]*\*\/)? = \{\s*isa = PBXNativeTarget;/g;
const NAME_FIELD = /\bname = ("(?:[^"\\]|\\.)*"|[^;]+);/;
const APP_PRODUCT = /productType = "com\.apple\.product-type\.application"/;

interface NativeTarget {
  readonly id: string;
  readonly name: string;
  readonly app: boolean;
}

const nativeTarget = (text: string, id: string): NativeTarget => {
  const body = objectBody(text, id)?.body ?? "";
  const name = NAME_FIELD.exec(body)?.[1]?.replace(/^"|"$/g, "") ?? id;
  return { id, name, app: APP_PRODUCT.test(body) };
};

const nativeTargets = (text: string) =>
  [...text.matchAll(NATIVE_TARGET)].map((match) => nativeTarget(text, match[1]!));

export const pbxPlan = (projectPath: string, text: string): ReminderPlan => {
  const targets = nativeTargets(text);
  const app = targets.find((target) => target.app);
  if (text.includes(MARKER)) return { kind: "done", project: projectPath, target: app?.name ?? "" };
  const target = app ?? targets[0];
  if (!target) return { kind: "manual", project: projectPath, reason: "it has no native target" };
  return { kind: "add", project: projectPath, target: target.name };
};

// Object ids in a project.pbxproj are 24 hex digits.
const ID_LENGTH = 24;

// A new object id, stable for the project and unlikely to collide with Xcode's.
const newId = (text: string, seed: string) => {
  for (let attempt = 0; ; attempt++) {
    const hash = createHash("sha256").update(`${seed}:${attempt}`).digest("hex");
    const id = hash.slice(0, ID_LENGTH).toUpperCase();
    if (!text.includes(id)) return id;
  }
};

const pbxString = (text: string) =>
  `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`;

const scriptPhase = (id: string, web: string) =>
  [
    `\t\t${id} /* ${STEP_NAME} */ = {`,
    "\t\t\tisa = PBXShellScriptBuildPhase;",
    "\t\t\talwaysOutOfDate = 1;",
    "\t\t\tbuildActionMask = 2147483647;",
    "\t\t\tfiles = (\n\t\t\t);",
    "\t\t\tinputFileListPaths = (\n\t\t\t);",
    "\t\t\tinputPaths = (\n\t\t\t);",
    `\t\t\tname = ${STEP_NAME};`,
    "\t\t\toutputFileListPaths = (\n\t\t\t);",
    "\t\t\toutputPaths = (\n\t\t\t);",
    "\t\t\trunOnlyForDeploymentPostprocessing = 0;",
    "\t\t\tshellPath = /bin/sh;",
    `\t\t\tshellScript = ${pbxString(reminderScript(web))};`,
    "\t\t\tshowEnvVarsInLog = 0;",
    "\t\t};",
    "",
  ].join("\n");

const SECTION_END = "/* End PBXShellScriptBuildPhase section */";
const SECTION_BEFORE =
  /\/\* Begin PBXSourcesBuildPhase section \*\/|\/\* Begin XCBuildConfiguration section \*\//;

// The phase object in its section, which is created before the sources section when missing.
const withPhaseObject = (text: string, phase: string) => {
  if (text.includes(SECTION_END)) return text.replace(SECTION_END, `${phase}${SECTION_END}`);
  const before = SECTION_BEFORE.exec(text);
  if (!before) return undefined;
  const section = `/* Begin PBXShellScriptBuildPhase section */\n${phase}${SECTION_END}\n\n`;
  return `${text.slice(0, before.index)}${section}${text.slice(before.index)}`;
};

// The phase first in the target's buildPhases.
const withPhaseFirst = (text: string, targetId: string, phaseId: string) => {
  const target = objectBody(text, targetId);
  if (!target) return undefined;
  const phases = /buildPhases = \(/.exec(target.body);
  if (!phases) return undefined;
  const at = target.open + phases.index + phases[0].length;
  return `${text.slice(0, at)}\n\t\t\t\t${phaseId} /* ${STEP_NAME} */,${text.slice(at)}`;
};

export const pbxWithStep = (text: string, projectPath: string, targetName: string, web: string) => {
  const target = nativeTargets(text).find((candidate) => candidate.name === targetName);
  if (!target) return undefined;
  const id = newId(text, `${projectPath}:${STEP_NAME}`);
  const withObject = withPhaseObject(text, scriptPhase(id, web));
  return withObject === undefined ? undefined : withPhaseFirst(withObject, target.id, id);
};

// ---- Both kinds, per project of a checkout (the same projects as the include line).

const isSpec = (path: string) => posix.basename(path) === "project.yml";

export const reminderPlans = Effect.fn("reminderPlans")(function* (checkout: string) {
  const files = yield* projectFiles(checkout);
  const specs = files.filter(isSpec);
  const generated = new Set(specs.map((spec) => posix.dirname(spec)));
  const plainProjects = files.filter(
    (file) =>
      file.endsWith(".xcodeproj/project.pbxproj") &&
      !generated.has(posix.dirname(posix.dirname(file))),
  );
  const specPlans = yield* Effect.forEach(specs, (spec) =>
    Effect.map(readTextIfPresent(join(checkout, spec)), (text) => yamlPlan(spec, text)),
  );
  const projectPlans = yield* Effect.forEach(plainProjects, (project) =>
    Effect.map(readTextIfPresent(join(checkout, project)), (text) => pbxPlan(project, text ?? "")),
  );
  return [...specPlans, ...projectPlans];
});

// Adds the step to one project; true when it wrote the file.
const applyReminder = (checkout: string, plan: ReminderPlan, web: string) =>
  Effect.gen(function* () {
    if (plan.kind !== "add") return false;
    const path = join(checkout, plan.project);
    const text = (yield* readTextIfPresent(path)) ?? "";
    const next = plan.project.endsWith("project.yml")
      ? yamlWithStep(text, plan.target, web)
      : pbxWithStep(text, plan.project, plan.target, web);
    if (next === undefined) return false;
    yield* writeAtomic(path, next).pipe(Effect.orDie);
    return true;
  });

// Adds the step where it is missing; returns the files changed.
export const applyReminders = Effect.fn("applyReminders")(function* (
  checkout: string,
  plans: ReadonlyArray<ReminderPlan>,
  web: string,
) {
  const written = yield* Effect.forEach(plans, (plan) => applyReminder(checkout, plan, web));
  return plans.filter((_, index) => written[index]).map((plan) => plan.project);
});
