// The environment `run` starts the build in. XCODE_XCCONFIG_FILE outranks build settings on the
// command line, so a shell that sets it (as `start` recommends) would point the build at the
// daemon's slot instead of run's own server: run leaves it out whenever it passes its settings.

const XCCONFIG_VARIABLE = "XCODE_XCCONFIG_FILE";

export interface RunEnvironment {
  // Variables changed for the build: undefined removes one (RunOptions.env).
  readonly env: Record<string, string | undefined>;
  // The line to print when the build loses the shell's XCODE_XCCONFIG_FILE, if it does.
  readonly note: string | undefined;
}

export const runEnvironment = (shellXcconfig: string | undefined): RunEnvironment => {
  if (!shellXcconfig) return { env: {}, note: undefined };
  return {
    env: { [XCCONFIG_VARIABLE]: undefined },
    note:
      `building without this shell's ${XCCONFIG_VARIABLE} (${shellXcconfig}): ` +
      "it would win over run's own cache settings",
  };
};
