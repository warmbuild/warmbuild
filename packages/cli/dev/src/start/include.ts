import { Effect } from "effect";
import type { Notice } from "@warmbuild/core/terminal/output";
import { type DevPaths } from "../dev.ts";
import { readConfig, updateConfig } from "../dev-config.ts";
import { describePlan, ensureProjectInclude } from "../include/project-include.ts";
import { harmfulOverrides } from "../include/cache-overrides.ts";
import { INCLUDE_LINE } from "../include/line.ts";
import { packagesNote } from "../include/swift-packages.ts";
import { type Plan } from "../include/plans.ts";
import { STEP_NAME } from "../reminder/step.ts";
import { addProjectSetup } from "../team-commands.ts";
import type { Ask, IncludeChoice } from "./options.ts";

type IncludeState = Effect.Success<ReturnType<typeof ensureProjectInclude>>;

const includeQuestion = (what: string, packages: ReadonlyArray<string>) => {
  const reach = packages.length
    ? "so Xcode and xcodebuild use Warmbuild for the project's own targets without " +
      "XCODE_XCCONFIG_FILE (its Swift package targets still need it)"
    : "so Xcode and xcodebuild use Warmbuild without XCODE_XCCONFIG_FILE";
  return (
    `Add one line to ${what} ${reach}, and a build step that tells Macs without Warmbuild how ` +
    "to get it? Commit them; those Macs build as before."
  );
};

const addedLine = (changed: ReadonlyArray<string>, stepFiles: ReadonlyArray<string>) => {
  const step = stepFiles.length
    ? ` and the ${STEP_NAME} build step (a warning with the install line on Macs without ` +
      `Warmbuild) to ${stepFiles.join(", ")}`
    : "";
  return `Added ${INCLUDE_LINE} to ${changed.join(", ")}${step}: commit it.`;
};

const declinedIn = (paths: DevPaths, repoRoot: string) =>
  Effect.map(readConfig(paths), (config) => (config.noInclude ?? []).includes(repoRoot));

const decideToAdd = (
  paths: DevPaths,
  repoRoot: string,
  choice: IncludeChoice,
  ask: Ask | undefined,
  question: string,
) =>
  Effect.gen(function* () {
    if (choice === "add") return true;
    const declined = yield* declinedIn(paths, repoRoot);
    if (choice !== "ask" || !ask || declined) return false;
    const yes = yield* ask(question);
    if (!yes) {
      yield* updateConfig(paths, (config) => ({
        ...config,
        noInclude: [...(config.noInclude ?? []), repoRoot],
      }));
    }
    return yes;
  });

const manualNotices = (plans: ReadonlyArray<Plan>): ReadonlyArray<Notice> =>
  plans.flatMap((plan) =>
    plan.kind === "manual"
      ? [
          {
            mark: "warn",
            text:
              `${plan.project}: ${plan.reason}. To use Warmbuild without XCODE_XCCONFIG_FILE, ` +
              "base its configurations on an xcconfig (Project > Info > Configurations) that " +
              `contains: ${INCLUDE_LINE}`,
          } satisfies Notice,
        ]
      : [],
  );

const suggestIncludeNotice = (what: string): Notice => ({
  mark: "warn",
  text: "Builds here need XCODE_XCCONFIG_FILE. Without it:",
  command: "warmbuild start --add-include",
  note: `(adds ${INCLUDE_LINE} to ${what})`,
});

const overrideNotices = (state: IncludeState): ReadonlyArray<Notice> =>
  harmfulOverrides(state.overrides).map((override) => ({
    mark: "warn",
    text:
      `${override.file} sets ${override.names.join(", ")} for the project or its targets, ` +
      "which wins over the include: without XCODE_XCCONFIG_FILE, builds use those values.",
  }));

const includingNotice = (state: IncludeState, xcconfig: string): Notice => {
  const through = state.including.join(", ");
  if (state.packages.length === 0) {
    const text =
      `Project: includes Warmbuild through ${through}; xcodebuild needs no environment ` +
      "variable.";
    return { mark: "ok", text };
  }
  return {
    mark: "ok",
    text: `Project: includes Warmbuild through ${through}, for the project's own targets only.`,
    more: [packagesNote(state.packages, xcconfig)],
  };
};

const addedNotices = (
  found: IncludeState,
  state: IncludeState,
  stepFiles: ReadonlyArray<string>,
) => {
  const notices: Array<Notice> = [{ mark: "ok", text: addedLine(state.changed, stepFiles) }];
  if (found.todo.some((plan) => plan.project.endsWith("project.yml"))) {
    const text = "XcodeGen: run xcodegen once so the project picks it up.";
    notices.push({ mark: "warn", text, command: "xcodegen" });
  }
  return notices;
};

export const NO_INCLUDE = { notices: [], included: false, packages: [] };

export const projectInclude = (
  paths: DevPaths,
  checkout: string,
  repoRoot: string,
  choice: IncludeChoice,
  ask: Ask | undefined,
) =>
  Effect.gen(function* () {
    const notices: Array<Notice> = [];
    const found = yield* ensureProjectInclude(checkout, paths.xcconfig, { add: false });
    let state = found;
    if (found.todo.length) {
      const what = found.todo.map(describePlan).join("; ");
      const question = includeQuestion(what, found.packages);
      const declinedBefore = yield* declinedIn(paths, repoRoot);
      const add = yield* decideToAdd(paths, repoRoot, choice, ask, question);
      if (add) {
        const setup = yield* addProjectSetup(checkout, paths);
        state = setup.include;
        notices.push(...addedNotices(found, state, setup.stepFiles));
      } else if (!declinedBefore) {
        notices.push(suggestIncludeNotice(what));
      }
    }
    notices.push(...manualNotices(state.manual));
    const included = state.including.length > 0;
    if (included) notices.push(...overrideNotices(state));
    const first = included ? [includingNotice(state, paths.xcconfig)] : [];
    return { notices: [...first, ...notices], included, packages: state.packages };
  });
