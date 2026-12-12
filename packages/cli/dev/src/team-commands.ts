import { Array as Arr, Console, Effect } from "effect";
import { type DevPaths } from "./dev.ts";
import { gitCheckout } from "./linked/repos.ts";
import { warmbuildWeb } from "@warmbuild/core/environment-variables";
import { EXIT_ERROR, EXIT_OK } from "@warmbuild/core/process/exit-codes";
import {
  describePlan,
  ensureProjectInclude,
  type IncludeState,
} from "./include/project-include.ts";
import { INCLUDE_LINE } from "./include/line.ts";
import { packagesNote } from "./include/swift-packages.ts";
import { applyReminders, reminderPlans } from "./reminder/reminder.ts";
import { type ReminderPlan, STEP_NAME } from "./reminder/step.ts";
import { DEFAULT_WEB } from "@warmbuild/core/service-urls";

export const webUrl: Effect.Effect<string> = Effect.map(warmbuildWeb, (web) =>
  (web ?? DEFAULT_WEB).replace(/\/$/, ""),
);

export const installLine = (web: string) => `curl -fsSL ${web}/install.sh | sh`;

export const teamMessage = (web: string) =>
  [
    "Our Xcode builds can reuse what CI already compiled (Warmbuild, read-only, nothing to " +
      "configure). Once, in your checkout of the repository:",
    "",
    `  ${installLine(web)}`,
    "",
    "It installs the warmbuild CLI in ~/.warmbuild (no sudo), signs you in with GitHub (read " +
      "access to the repository is enough), and starts the cache, which comes back after a " +
      "reboot and updates itself. Check it with: warmbuild status",
    "Homebrew: brew install warmbuild/tap/warmbuild, then warmbuild login && warmbuild start in " +
      "the repository.",
    "No GitHub access to the repository? Ask an admin for an invite link (dashboard, Team tab).",
  ].join("\n");

export const addProjectSetup = Effect.fn("addProjectSetup")(function* (
  checkout: string,
  paths: DevPaths,
  web?: string,
) {
  const include = yield* ensureProjectInclude(checkout, paths.xcconfig, { add: true });
  const reminders = yield* reminderPlans(checkout);
  const stepFiles = yield* applyReminders(checkout, reminders, web ?? (yield* webUrl));
  return { include, reminders, stepFiles };
});

const addedIncludeLine = (include: IncludeState) => {
  const files = include.changed.join(", ");
  const reach = include.packages.length
    ? "the project's own targets use the cache with no environment variable."
    : "Xcode and xcodebuild use the cache with no environment variable.";
  return `Added ${INCLUDE_LINE} to ${files}: on Macs with Warmbuild, ${reach}`;
};

const addedStepLines = (reminders: ReadonlyArray<ReminderPlan>, stepFiles: ReadonlyArray<string>) =>
  reminders
    .filter(
      (plan): plan is Extract<ReminderPlan, { kind: "add" }> =>
        plan.kind === "add" && stepFiles.includes(plan.project),
    )
    .map(
      (plan) =>
        `Added the "${STEP_NAME}" build step to ${plan.target} ` +
        `(${plan.project}): on Macs without Warmbuild, one build warning with the install line.`,
    );

const manualLines = (include: IncludeState, reminders: ReadonlyArray<ReminderPlan>) => [
  ...include.manual.flatMap((plan) =>
    plan.kind === "manual"
      ? [
          `${plan.project}: ${plan.reason}. Base its configurations on an xcconfig that ` +
            `contains ${INCLUDE_LINE} (Project > Info > Configurations).`,
        ]
      : [],
  ),
  ...reminders.flatMap((plan) =>
    plan.kind === "manual" ? [`${plan.project}: no build step added (${plan.reason}).`] : [],
  ),
];

const quoted = (file: string) => (/\s/.test(file) ? JSON.stringify(file) : file);

const COMMIT_MESSAGE = "build: use CI's compiled code when Warmbuild is installed";

const commitLines = (changed: ReadonlyArray<string>) => [
  ...(changed.some((file) => file.endsWith("project.yml"))
    ? ["XcodeGen: run xcodegen so the generated project picks the changes up."]
    : []),
  "",
  "Commit it, then tell the team (warmbuild invite prints the message):",
  `  git add ${changed.map(quoted).join(" ")} && git commit -m "${COMMIT_MESSAGE}"`,
];

const nothingChangedLine = (include: IncludeState, reminders: ReadonlyArray<ReminderPlan>) => {
  const done = include.including.length > 0 || reminders.some((plan) => plan.kind === "done");
  return done
    ? "The project is set up already; nothing changed."
    : "Found no Xcode project (project.yml or .xcodeproj) in this repository.";
};

const initReport = (
  include: IncludeState,
  reminders: ReadonlyArray<ReminderPlan>,
  stepFiles: ReadonlyArray<string>,
) => {
  const changed = Arr.dedupe([...include.changed, ...stepFiles]);
  const added = include.changed.length > 0;
  const todo = include.todo.length
    ? [`Could not add the include line to ${include.todo.map(describePlan).join("; ")}.`]
    : [];
  return [
    ...(added ? [addedIncludeLine(include)] : []),
    ...(added && include.packages.length
      ? [packagesNote(include.packages, "$HOME/.warmbuild/warmbuild.xcconfig")]
      : []),
    ...addedStepLines(reminders, stepFiles),
    ...todo,
    ...manualLines(include, reminders),
    ...(changed.length === 0 ? [nothingChangedLine(include, reminders)] : commitLines(changed)),
  ];
};

export const devInit = Effect.fn("devInit")(function* (options: {
  readonly dir: string;
  readonly paths: DevPaths;
  readonly web?: string;
}) {
  const checkout = yield* gitCheckout(options.dir);
  if (!checkout) {
    yield* Console.log("warmbuild: run init inside the repository (a git checkout).");
    return EXIT_ERROR;
  }
  const setup = yield* addProjectSetup(checkout, options.paths, options.web);
  const lines = initReport(setup.include, setup.reminders, setup.stepFiles);
  yield* Effect.forEach(lines, (line) => Console.log(line));
  return EXIT_OK;
});
