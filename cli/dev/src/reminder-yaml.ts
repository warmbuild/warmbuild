import { isMap, isSeq, parseDocument, type YAMLMap } from "yaml";
import { MARKER, type ReminderPlan, reminderScript, STEP_NAME } from "./reminder-step.ts";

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

const productType = (target: YamlTarget) =>
  isMap(target.value) ? target.value.get("type") : undefined;

const isApp = (target: YamlTarget) => {
  const type = productType(target);
  return typeof type === "string" && APP_TYPES.test(type);
};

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

const endOfLineAt = (text: string, offset: number) => {
  if (offset > 0 && text[offset - 1] === "\n") return offset;
  const newline = text.indexOf("\n", offset);
  return newline < 0 ? text.length : newline + 1;
};

type Ranged = { readonly range?: [number, number, number] | null } | null | undefined;

interface Insertion {
  readonly at: number;
  readonly itemIndent: string;
  readonly preBuildScriptsKey: string;
}

const insertionPoint = (text: string, target: YAMLMap): Insertion | undefined => {
  const firstKey = target.items[0]!.key as Ranged;
  if (!firstKey?.range || !target.range) return undefined;
  const indent = " ".repeat(column(text, firstKey.range[0]));
  const scripts = target.get("preBuildScripts", true);
  if (scripts === undefined) {
    return {
      at: endOfLineAt(text, target.range[1]),
      itemIndent: `${indent}  `,
      preBuildScriptsKey: `${indent}preBuildScripts:\n`,
    };
  }
  const blockList = isSeq(scripts) && !scripts.flow && scripts.range && scripts.items.length > 0;
  if (!blockList) return undefined;
  const first = scripts.items[0] as Ranged;
  if (!first?.range) return undefined;
  return {
    at: endOfLineAt(text, scripts.range![1]),
    itemIndent: " ".repeat(Math.max(0, column(text, first.range[0]) - 2)),
    preBuildScriptsKey: "",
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
    `${insertion.preBuildScriptsKey}${itemIndent}- name: ${STEP_NAME}\n` +
    `${itemIndent}  script: |\n${body}\n` +
    `${itemIndent}  basedOnDependencyAnalysis: false\n${itemIndent}  showEnvVars: false\n`
  );
};

type SpecJson = { targets: Record<string, Record<string, unknown>> };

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
