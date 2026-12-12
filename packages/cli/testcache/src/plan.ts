import { TestResult } from "@warmbuild/api/cache-api";
import { Option, Schema } from "effect";
import { merged, type Narrowing, parseArgs, scopeOf } from "./narrowing.ts";
import type { KeyedTarget } from "./test-key.ts";

export const PLAN_VERSION = 1;

export const PlannedTarget = Schema.Struct({
  target: Schema.String,
  configuration: Schema.String,
  bundle: Schema.String,
  key: Schema.String,
  scope: Schema.Literals(["whole", "partial"]),
  reused: Schema.NullOr(TestResult),
});
export type PlannedTarget = typeof PlannedTarget.Type;

export const Plan = Schema.Struct({
  version: Schema.Number,
  createdAt: Schema.Number,
  off: Schema.NullOr(Schema.String),
  targets: Schema.Array(PlannedTarget),
  args: Schema.Array(Schema.String),
  tests: Schema.Literals(["all", "some", "none"]),
});
export type Plan = typeof Plan.Type;

const targetOfId = (id: string) => id.split("/")[0]!;

const targetsReusedInEveryConfiguration = (planned: ReadonlyArray<PlannedTarget>) => {
  const names = [...new Set(planned.map((entry) => entry.target))];
  const allReused = (name: string) =>
    planned.filter((entry) => entry.target === name).every((entry) => entry.reused);
  return { names, reused: new Set(names.filter(allReused)) };
};

const testsLeft = (
  left: ReadonlyArray<string>,
  emptied: boolean,
  narrowed: boolean,
): Plan["tests"] => {
  if (left.length === 0 || emptied) return "none";
  return narrowed ? "some" : "all";
};

const plannedScope = (all: Narrowing, selection: Narrowing, target: string) => {
  if (scopeOf(all, target) === "none") return "none";
  return scopeOf(selection, target);
};

const plannedTargets = (
  targets: ReadonlyArray<KeyedTarget>,
  narrowing: Narrowing,
  selection: Narrowing,
  found: ReadonlyArray<TestResult>,
  off: string | null,
) => {
  const byKey = new Map(found.map((result) => [result.key, result]));
  const planned: Array<PlannedTarget> = [];
  for (const target of targets) {
    const scope = plannedScope(narrowing, selection, target.name);
    if (scope === "none") continue;
    const reused = off ? null : (byKey.get(target.key) ?? null);
    const { name, configuration, bundle, key } = target;
    planned.push({ target: name, configuration, bundle, key, scope, reused });
  }
  return planned;
};

export const plan = (
  targets: ReadonlyArray<KeyedTarget>,
  args: string,
  found: ReadonlyArray<TestResult>,
  off: string | null,
  now = Date.now(),
  fixed = "",
): Plan => {
  const selection = parseArgs(args);
  const narrowing = merged(parseArgs(fixed), selection);
  const planned = plannedTargets(targets, narrowing, selection, found, off);
  const { names, reused } = targetsReusedInEveryConfiguration(planned);
  const partlyReusedRunEverywhere = planned.map((entry) =>
    reused.has(entry.target) ? entry : { ...entry, reused: null },
  );
  const notReused = (id: string) => !reused.has(targetOfId(id));
  const only = narrowing.only.filter(notReused);
  const skip = [...narrowing.skip.filter(notReused), ...[...reused].sort()];
  const left = names.filter((name) => !reused.has(name));
  const emptied = narrowing.only.length > 0 && only.length === 0;
  return {
    version: PLAN_VERSION,
    createdAt: now,
    off,
    targets: partlyReusedRunEverywhere,
    args: [
      ...narrowing.rest,
      ...only.map((id) => `-only-testing:${id}`),
      ...skip.map((id) => `-skip-testing:${id}`),
    ],
    tests: testsLeft(left, emptied, skip.length > 0 || only.length > 0),
  };
};

export const FULL_RUN_TOKEN = "[warmbuild full tests]";

const RunEvent = Schema.Struct({
  head_commit: Schema.optional(
    Schema.NullOr(Schema.Struct({ message: Schema.optional(Schema.String) })),
  ),
  pull_request: Schema.optional(
    Schema.Struct({
      title: Schema.optional(Schema.String),
      body: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
});

export const forcedOff = (event: unknown): string | null => {
  const decoded = Schema.decodeUnknownOption(RunEvent)(event);
  if (Option.isNone(decoded)) return null;
  const { head_commit: headCommit, pull_request: pullRequest } = decoded.value;
  const texts = [headCommit?.message, pullRequest?.title, pullRequest?.body];
  const asks = texts.some((text) => text?.toLowerCase().includes(FULL_RUN_TOKEN));
  return asks ? `${FULL_RUN_TOKEN} asked for every test` : null;
};

const short = (sha: string) => sha.slice(0, 7);

const CONFIGURATION_OF_SCHEME_WITHOUT_TEST_PLAN = "Test Scheme Action";

const whatHappened = (target: PlannedTarget, repository: string) => {
  const from = target.reused;
  if (from) {
    const run = `[${from.runId}](https://github.com/${repository}/actions/runs/${from.runId})`;
    const took = `${from.tests} tests, ${Math.round(from.durationMs / 1000)} s`;
    return `reused from run ${run} (commit ${short(from.sha)}): ${took}`;
  }
  if (target.scope === "partial") return "runs some tests (not recorded: a partial run)";
  return "runs (recorded if it passes)";
};

const targetLabel = (target: PlannedTarget) => {
  const shown =
    target.configuration && target.configuration !== CONFIGURATION_OF_SCHEME_WITHOUT_TEST_PLAN;
  return `${target.target}${shown ? ` (${target.configuration})` : ""}`;
};

const rowPerTargetAndConfiguration = (p: Plan, repository: string) => {
  const seen = new Set<string>();
  const rows: Array<string> = [];
  for (const target of p.targets) {
    const id = `${target.target}\0${target.configuration}`;
    if (seen.has(id)) continue;
    seen.add(id);
    rows.push(`| ${targetLabel(target)} | ${whatHappened(target, repository)} |`);
  }
  return rows;
};

const countTargets = (targets: ReadonlyArray<PlannedTarget>) =>
  new Set(targets.map((target) => target.target)).size;

export const markdown = (p: Plan, repository: string): string => {
  if (p.off) return `**Test cache:** off (${p.off}); passing targets are still recorded.\n`;
  if (p.targets.length === 0) return "**Test cache:** no test target runs.\n";
  const reused = countTargets(p.targets.filter((target) => target.reused));
  const head =
    p.tests === "none"
      ? "**Test cache:** every test target passed before with the same products; nothing runs."
      : `**Test cache:** ${reused} of ${countTargets(p.targets)} test targets reused.`;
  const rows = rowPerTargetAndConfiguration(p, repository);
  return [head, "", "| Test target | |", "| --- | --- |", ...rows, ""].join("\n");
};
