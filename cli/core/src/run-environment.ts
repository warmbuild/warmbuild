const XCCONFIG_VARIABLE = "XCODE_XCCONFIG_FILE";

export interface RunEnvironment {
  readonly env: Record<string, string | undefined>;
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
