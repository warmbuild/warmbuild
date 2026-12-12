import { Effect } from "effect";
import { cacheOverrides, type Override } from "./cache-overrides.ts";
import { includePlans, type Plan, planDone } from "./include-plans.ts";
import { applyPlans } from "./include-writes.ts";
import { syncLocalIncludes } from "./local-includes.ts";
import { packageDependencies } from "./swift-packages.ts";

export { harmfulOverrides } from "./cache-overrides.ts";
export { INCLUDE_LINE } from "./include-line.ts";
export type { Plan } from "./include-plans.ts";
export { type IncludeScans, syncLinkedIncludes } from "./local-includes.ts";
export { packagesNote } from "./swift-packages.ts";

export interface IncludeState {
  readonly plans: ReadonlyArray<Plan>;
  readonly todo: ReadonlyArray<Plan>;
  readonly manual: ReadonlyArray<Plan>;
  readonly changed: ReadonlyArray<string>;
  readonly including: ReadonlyArray<string>;
  readonly packages: ReadonlyArray<string>;
  readonly overrides: ReadonlyArray<Override>;
}

const todoOf = (plans: ReadonlyArray<Plan>) =>
  plans.filter((plan) => !planDone(plan) && plan.kind !== "manual");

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

export const describePlan = (plan: Plan) => {
  if (plan.kind === "xcconfigs") return plan.missing.join(", ");
  if (plan.kind === "xcodegen-create")
    return `${plan.file} (new) and configFiles in ${plan.project}`;
  return plan.project;
};
