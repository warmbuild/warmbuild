import { join, posix } from "node:path";
import { Effect } from "effect";
import { readTextIfPresent, writeAtomic } from "@warmbuild/core/files";
import { projectFiles } from "./project-files.ts";
import { pbxPlan, pbxWithStep } from "./reminder-pbxproj.ts";
import type { ReminderPlan } from "./reminder-step.ts";
import { yamlPlan, yamlWithStep } from "./reminder-yaml.ts";

export { type ReminderPlan, STEP_NAME } from "./reminder-step.ts";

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

export const applyReminders = Effect.fn("applyReminders")(function* (
  checkout: string,
  plans: ReadonlyArray<ReminderPlan>,
  web: string,
) {
  const written = yield* Effect.forEach(plans, (plan) => applyReminder(checkout, plan, web));
  return plans.filter((_, index) => written[index]).map((plan) => plan.project);
});
