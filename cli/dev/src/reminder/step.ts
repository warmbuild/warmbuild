// On a Mac without Warmbuild, each build shows one Xcode warning with the install line. It only
// reads a build setting (INSTALLED_SETTING), so it touches no file and never fails the build.

export const STEP_NAME = "Warmbuild";
export const MARKER = "WARMBUILD_INSTALLED";

export const reminderScript = (web: string) =>
  [
    `# Warmbuild (${web}): on a Mac without it, one warning with the install line. ` +
      "Never fails the build.",
    `[ "\${${MARKER}:-}" = YES ] || [ -n "\${CI:-}" ] || ` +
      `echo "warning: Builds can reuse CI's compiled code: curl -fsSL ${web}/install.sh | sh"`,
    "",
  ].join("\n");

export type ReminderPlan =
  | { readonly kind: "done"; readonly project: string; readonly target: string }
  | { readonly kind: "add"; readonly project: string; readonly target: string }
  | { readonly kind: "manual"; readonly project: string; readonly reason: string };
