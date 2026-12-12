import type { YAMLMap } from "yaml";
import { NO_ACTIONS } from "./steps.ts";
import type { PlanOptions } from "./setup.ts";

export interface Context {
  readonly text: string;
  readonly root: YAMLMap;
  readonly indent: number;
  readonly options: PlanOptions;
  readonly xcodeCallees: ReadonlySet<string>;
}

export const buildingOf = (context: Context) => context.options.buildingActions ?? NO_ACTIONS;
