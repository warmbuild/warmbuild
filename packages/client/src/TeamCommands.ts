import { gitCheckout, type DevPaths } from "./Dev.ts";
import { describePlan, ensureProjectInclude, INCLUDE_LINE, packagesNote } from "./ProjectInclude.ts";
import { applyReminders, reminderPlans, STEP_NAME } from "./Reminder.ts";

// So a team never has to remember the CLI: `init` commits the project's side once, `invite` prints
// what to tell everyone else.

export const DEFAULT_WEB = "https://warmbuild-dev.mikitahimpel.com";
export const webUrl = () => (process.env.WARMBUILD_WEB ?? DEFAULT_WEB).replace(/\/$/, "");
export const installLine = (web = webUrl()) => `curl -fsSL ${web}/install.sh | sh`;

// The message `warmbuild invite` prints (and the dashboard's Team tab shows), for the team chat.
export const teamMessage = (web = webUrl()) =>
  [
    "Our Xcode builds can reuse what CI already compiled (Warmbuild, read-only, nothing to configure). Once, in your checkout of the repository:",
    "",
    `  ${installLine(web)}`,
    "",
    "It installs the warmbuild CLI in ~/.warmbuild (no sudo), signs you in with GitHub (read access to the repository is enough), and starts the cache, which comes back after a reboot and updates itself. Check it with: warmbuild status",
    "Homebrew: brew install mikitahimpel/tap/warmbuild, then warmbuild login && warmbuild start in the repository.",
    "No GitHub access to the repository? Ask an admin for an invite link (dashboard, Team tab).",
  ].join("\n");

// Adds both project changes a team commits once: the optional include (ProjectInclude.ts) and the
// build step that, on Macs without Warmbuild, prints how to get it (Reminder.ts).
export const addProjectSetup = (checkout: string, paths: DevPaths, web = webUrl()) => {
  const include = ensureProjectInclude(checkout, paths.xcconfig, { add: true });
  const reminders = reminderPlans(checkout);
  const stepFiles = applyReminders(checkout, reminders, web);
  return { include, reminders, stepFiles };
};

export const devInit = (options: { readonly dir: string; readonly paths: DevPaths; readonly print: (line: string) => void; readonly web?: string }) => {
  const p = options.print;
  const checkout = gitCheckout(options.dir);
  if (!checkout) {
    p("warmbuild: run init inside the repository (a git checkout).");
    return 1;
  }
  const { include, reminders, stepFiles } = addProjectSetup(checkout, options.paths, options.web);
  const changed = [...new Set([...include.changed, ...stepFiles])];
  if (include.changed.length)
    p(
      include.packages.length
        ? `Added ${INCLUDE_LINE} to ${include.changed.join(", ")}: on Macs with Warmbuild, the project's own targets use the cache with no environment variable.`
        : `Added ${INCLUDE_LINE} to ${include.changed.join(", ")}: on Macs with Warmbuild, Xcode and xcodebuild use the cache with no environment variable.`,
    );
  if (include.changed.length && include.packages.length) p(packagesNote(include.packages, "$HOME/.warmbuild/warmbuild.xcconfig"));
  for (const r of reminders) {
    if (r.kind === "add" && stepFiles.includes(r.project)) p(`Added the "${STEP_NAME}" build step to ${r.target} (${r.project}): on Macs without Warmbuild, one build warning with the install line.`);
  }
  if (include.todo.length) p(`Could not add the include line to ${include.todo.map(describePlan).join("; ")}.`);
  for (const m of include.manual) if (m.kind === "manual") p(`${m.project}: ${m.reason}. Base its configurations on an xcconfig that contains ${INCLUDE_LINE} (Project > Info > Configurations).`);
  for (const r of reminders) if (r.kind === "manual") p(`${r.project}: no build step added (${r.reason}).`);
  if (changed.length === 0) {
    const done = include.including.length > 0 || reminders.some((r) => r.kind === "done");
    p(done ? "The project is set up already; nothing changed." : "Found no Xcode project (project.yml or .xcodeproj) in this repository.");
  } else {
    if (changed.some((f) => f.endsWith("project.yml"))) p("XcodeGen: run xcodegen so the generated project picks the changes up.");
    p("");
    p("Commit it, then tell the team (warmbuild invite prints the message):");
    p(`  git add ${changed.map((f) => (/\s/.test(f) ? JSON.stringify(f) : f)).join(" ")} && git commit -m "build: use CI's compiled code when Warmbuild is installed"`);
  }
  return 0;
};
