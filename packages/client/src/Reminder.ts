import { createHash } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import { isMap, isSeq, parseDocument } from "yaml";
import { projectFiles } from "./ProjectInclude.ts";

// A build step the repository owner commits once (`warmbuild init`), so nobody has to remember the
// CLI: on a Mac without Warmbuild, each build of the app shows one Xcode warning with the install
// line. It reads one build setting that Warmbuild's xcconfigs set (WARMBUILD_INSTALLED, Dev.ts), so
// it touches no file (user script sandboxing is fine), downloads and runs nothing, never fails the
// build, takes a few milliseconds of /bin/sh, and says nothing where Warmbuild is installed
// (running or stopped) or on CI.

export const STEP_NAME = "Warmbuild";
const MARKER = "WARMBUILD_INSTALLED";

export const reminderScript = (web: string) =>
  [
    `# Warmbuild (${web}): on a Mac without it, one warning with the install line. Never fails the build.`,
    `[ "\${${MARKER}:-}" = YES ] || [ -n "\${CI:-}" ] || echo "warning: Builds can reuse CI's compiled code: curl -fsSL ${web}/install.sh | sh"`,
    "",
  ].join("\n");

export type ReminderPlan =
  | { readonly kind: "done"; readonly project: string; readonly target: string }
  | { readonly kind: "add"; readonly project: string; readonly target: string }
  | { readonly kind: "manual"; readonly project: string; readonly reason: string };

const read = (path: string) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};

const writeAtomic = (path: string, text: string) => {
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, text);
  renameSync(temp, path);
};

// ---- XcodeGen (project.yml): a preBuildScripts entry on the first application target.

const APP_TYPES = /^application(\.|$)/;

const yamlTargets = (text: string) => {
  const doc = parseDocument(text, { keepSourceTokens: true });
  if (doc.errors.length) return { doc, error: "project.yml does not parse" } as const;
  const targets = doc.get("targets");
  if (!isMap(targets) || targets.items.length === 0) return { doc, error: "project.yml lists no targets of its own (included files or templates: add the step by hand)" } as const;
  return { doc, targets } as const;
};

const yamlPlan = (checkout: string, rel: string): ReminderPlan => {
  const text = read(join(checkout, rel));
  if (text === undefined) return { kind: "manual", project: rel, reason: "project.yml cannot be read" };
  const found = yamlTargets(text);
  if ("error" in found) return { kind: "manual", project: rel, reason: found.error! };
  const entries = found.targets.items.map((pair) => ({ name: String((pair.key as { value?: unknown })?.value ?? pair.key), value: pair.value }));
  for (const e of entries) if (isMap(e.value) && JSON.stringify(e.value.toJSON()).includes(MARKER)) return { kind: "done", project: rel, target: e.name };
  const app = entries.find((e) => isMap(e.value) && APP_TYPES.test(String(e.value.get("type") ?? ""))) ?? entries.find((e) => isMap(e.value));
  if (!app) return { kind: "manual", project: rel, reason: "no target in project.yml is a mapping" };
  return { kind: "add", project: rel, target: app.name };
};

const column = (text: string, offset: number) => offset - (text.lastIndexOf("\n", offset - 1) + 1);
// The offset after the line a node's content ends on.
const lineEnd = (text: string, offset: number) => {
  if (offset > 0 && text[offset - 1] === "\n") return offset;
  const nl = text.indexOf("\n", offset);
  return nl < 0 ? text.length : nl + 1;
};

// Inserted as text, so the rest of project.yml keeps its formatting and comments; the result is
// parsed back and must differ only by the new step, or nothing is written.
const yamlApply = (checkout: string, rel: string, target: string, web: string) => {
  const path = join(checkout, rel);
  const text = read(path) ?? "";
  const found = yamlTargets(text);
  if ("error" in found) return false;
  const t = found.targets.get(target, true);
  if (!isMap(t) || t.flow || !t.range || t.items.length === 0) return false;
  const firstKey = t.items[0]!.key as { range?: [number, number, number] } | null;
  if (!firstKey?.range) return false;
  const indent = " ".repeat(column(text, firstKey.range[0]));
  const scripts = t.get("preBuildScripts", true);
  let at: number;
  let itemIndent: string;
  let head = "";
  if (scripts === undefined) {
    at = lineEnd(text, t.range[1]);
    itemIndent = `${indent}  `;
    head = `${indent}preBuildScripts:\n`;
  } else if (isSeq(scripts) && !scripts.flow && scripts.range && scripts.items.length > 0) {
    const first = scripts.items[0] as { range?: [number, number, number] };
    if (!first.range) return false;
    at = lineEnd(text, scripts.range[1]);
    itemIndent = " ".repeat(Math.max(0, column(text, first.range[0]) - 2));
  } else return false;
  const body = reminderScript(web).trimEnd().split("\n").map((l) => `${itemIndent}    ${l}`).join("\n");
  const block = `${head}${itemIndent}- name: ${STEP_NAME}\n${itemIndent}  script: |\n${body}\n${itemIndent}  basedOnDependencyAnalysis: false\n${itemIndent}  showEnvVars: false\n`;
  const next = `${text.slice(0, at)}${at > 0 && text[at - 1] !== "\n" ? "\n" : ""}${block}${text.slice(at)}`;
  // Check: the same document plus exactly this step.
  const before = parseDocument(text).toJSON() as { targets: Record<string, Record<string, unknown>> };
  const after = parseDocument(next).toJSON() as { targets: Record<string, Record<string, unknown>> } | null;
  const steps = after?.targets?.[target]?.preBuildScripts as Array<Record<string, unknown>> | undefined;
  const added = steps?.at(-1);
  if (!after || !added || added.name !== STEP_NAME || added.script !== reminderScript(web)) return false;
  const expected = structuredClone(before);
  const old = (expected.targets[target]!.preBuildScripts as Array<unknown> | undefined) ?? [];
  expected.targets[target]!.preBuildScripts = [...old, added];
  if (JSON.stringify(after) !== JSON.stringify(expected)) return false;
  writeAtomic(path, next);
  return true;
};

// ---- A plain .xcodeproj: a PBXShellScriptBuildPhase first in the first application target.

const objectBody = (text: string, id: string) => {
  const start = new RegExp(`\\n\\s*${id}(?: /\\*[^*]*\\*/)? = \\{`).exec(text);
  if (!start) return undefined;
  let depth = 0;
  for (let i = start.index + start[0].length - 1; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) return { start: start.index, open: start.index + start[0].length, close: i, body: text.slice(start.index + start[0].length, i) };
  }
  return undefined;
};

const nativeTargets = (text: string) => {
  const out: Array<{ id: string; name: string; app: boolean }> = [];
  for (const m of text.matchAll(/\n\s*([0-9A-F]{24})(?: \/\*[^*]*\*\/)? = \{\s*isa = PBXNativeTarget;/g)) {
    const body = objectBody(text, m[1]!)?.body ?? "";
    const name = /\bname = ("(?:[^"\\]|\\.)*"|[^;]+);/.exec(body)?.[1]?.replace(/^"|"$/g, "") ?? m[1]!;
    out.push({ id: m[1]!, name, app: /productType = "com\.apple\.product-type\.application"/.test(body) });
  }
  return out;
};

const pbxPlan = (checkout: string, rel: string): ReminderPlan => {
  const text = read(join(checkout, rel)) ?? "";
  const targets = nativeTargets(text);
  if (text.includes(MARKER)) return { kind: "done", project: rel, target: targets.find((t) => t.app)?.name ?? "" };
  const target = targets.find((t) => t.app) ?? targets[0];
  if (!target) return { kind: "manual", project: rel, reason: "it has no native target" };
  return { kind: "add", project: rel, target: target.name };
};

// A new object id, stable for the project and unlikely to collide with Xcode's.
const newId = (text: string, seed: string) => {
  for (let i = 0; ; i++) {
    const id = createHash("sha256").update(`${seed}:${i}`).digest("hex").slice(0, 24).toUpperCase();
    if (!text.includes(id)) return id;
  }
};

const pbxString = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`;

const pbxApply = (checkout: string, rel: string, targetName: string, web: string) => {
  const path = join(checkout, rel);
  let text = read(path) ?? "";
  const target = nativeTargets(text).find((t) => t.name === targetName);
  if (!target) return false;
  const id = newId(text, `${rel}:${STEP_NAME}`);
  const object = [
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
  const end = "/* End PBXShellScriptBuildPhase section */";
  if (text.includes(end)) text = text.replace(end, `${object}${end}`);
  else {
    const before = /\/\* Begin PBXSourcesBuildPhase section \*\/|\/\* Begin XCBuildConfiguration section \*\//.exec(text);
    if (!before) return false;
    text = `${text.slice(0, before.index)}/* Begin PBXShellScriptBuildPhase section */\n${object}${end}\n\n${text.slice(before.index)}`;
  }
  const t = objectBody(text, target.id);
  if (!t) return false;
  const phases = /buildPhases = \(/.exec(t.body);
  if (!phases) return false;
  const at = t.open + phases.index + phases[0].length;
  text = `${text.slice(0, at)}\n\t\t\t\t${id} /* ${STEP_NAME} */,${text.slice(at)}`;
  writeAtomic(path, text);
  return true;
};

// ---- Both kinds, per project of a checkout (the same projects as the include line).

export const reminderPlans = (checkout: string): Array<ReminderPlan> => {
  const files = projectFiles(checkout);
  const ymls = files.filter((f) => posix.basename(f) === "project.yml");
  const generated = new Set(ymls.map((y) => posix.dirname(y)));
  const plans = ymls.map((y) => yamlPlan(checkout, y));
  for (const p of files.filter((f) => f.endsWith(".xcodeproj/project.pbxproj"))) {
    if (!generated.has(posix.dirname(posix.dirname(p)))) plans.push(pbxPlan(checkout, p));
  }
  return plans;
};

// Adds the step where it is missing; returns the files changed.
export const applyReminders = (checkout: string, plans: ReadonlyArray<ReminderPlan>, web: string): Array<string> => {
  const changed: Array<string> = [];
  for (const p of plans) {
    if (p.kind !== "add") continue;
    const ok = p.project.endsWith("project.yml") ? yamlApply(checkout, p.project, p.target, web) : pbxApply(checkout, p.project, p.target, web);
    if (ok) changed.push(p.project);
  }
  return changed;
};
