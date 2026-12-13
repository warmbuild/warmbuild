import { outputIfSucceeds } from "@warmbuild/core/process/run-command";

const HUNG_TOOL_TIMEOUT = "60 seconds";

export const toolOutput = (command: string, args: ReadonlyArray<string>) =>
  outputIfSucceeds(command, args, { timeout: HUNG_TOOL_TIMEOUT });
