import { join } from "node:path";
import { Effect } from "effect";
import { writeAtomic } from "@warmbuild/core/files";
import { CREATED_NAME, INCLUDE_BLOCK } from "./include-line.ts";
import type { Plan } from "./include-plans.ts";
import { readIn } from "./project-files.ts";

export const appendedOnOwnLine = (text: string, block: string) =>
  `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}${block}`;

const YAML_PLAIN_KEY = /^[A-Za-z0-9_ -]+$/;

const configFilesBlock = (configs: ReadonlyArray<string>) => {
  const lines = configs.map(
    (config) =>
      `  ${YAML_PLAIN_KEY.test(config) ? config : JSON.stringify(config)}: ${CREATED_NAME}`,
  );
  return `configFiles:\n${lines.join("\n")}\n`;
};

export const writeFile = (path: string, text: string) => writeAtomic(path, text).pipe(Effect.orDie);

const addToXcconfig = (checkout: string, file: string) =>
  Effect.gen(function* () {
    const text = (yield* readIn(checkout, file)) ?? "";
    yield* writeFile(join(checkout, file), appendedOnOwnLine(text, INCLUDE_BLOCK));
  });

const createForXcodegen = (checkout: string, plan: Extract<Plan, { kind: "xcodegen-create" }>) =>
  Effect.gen(function* () {
    yield* writeFile(
      join(checkout, plan.file),
      `// The project's base configuration (project.yml configFiles).\n${INCLUDE_BLOCK}`,
    );
    // Appended as text so the rest of project.yml keeps its formatting and comments.
    const text = (yield* readIn(checkout, plan.project)) ?? "";
    yield* writeFile(
      join(checkout, plan.project),
      appendedOnOwnLine(text, configFilesBlock(plan.configs)),
    );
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

export const applyPlans = Effect.fn("applyPlans")(function* (
  checkout: string,
  plans: ReadonlyArray<Plan>,
) {
  const changed = yield* Effect.forEach(plans, (plan) => applyPlan(checkout, plan));
  return changed.flat();
});
