import { createHash } from "node:crypto";
import { pbxObject } from "../include/pbxproj-objects.ts";
import { MARKER, type ReminderPlan, reminderScript, STEP_NAME } from "./step.ts";

const NATIVE_TARGET = /\n\s*([0-9A-F]{24})(?: \/\*[^*]*\*\/)? = \{\s*isa = PBXNativeTarget;/g;
const NAME_FIELD = /\bname = ("(?:[^"\\]|\\.)*"|[^;]+);/;
const APP_PRODUCT = 'productType = "com.apple.product-type.application"';

interface NativeTarget {
  readonly id: string;
  readonly name: string;
  readonly app: boolean;
}

const nativeTarget = (text: string, id: string): NativeTarget => {
  const body = pbxObject(text, id)?.body ?? "";
  const name = NAME_FIELD.exec(body)?.[1]?.replace(/^"|"$/g, "") ?? id;
  return { id, name, app: body.includes(APP_PRODUCT) };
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

const OBJECT_ID_LENGTH = 24;

const newId = (text: string, seed: string) => {
  for (let attempt = 0; ; attempt++) {
    const hash = createHash("sha256").update(`${seed}:${attempt}`).digest("hex");
    const id = hash.slice(0, OBJECT_ID_LENGTH).toUpperCase();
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

const withPhaseObject = (text: string, phase: string) => {
  if (text.includes(SECTION_END)) return text.replace(SECTION_END, `${phase}${SECTION_END}`);
  const before = SECTION_BEFORE.exec(text);
  if (!before) return undefined;
  const section = `/* Begin PBXShellScriptBuildPhase section */\n${phase}${SECTION_END}\n\n`;
  return `${text.slice(0, before.index)}${section}${text.slice(before.index)}`;
};

const withPhaseFirst = (text: string, targetId: string, phaseId: string) => {
  const target = pbxObject(text, targetId);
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
