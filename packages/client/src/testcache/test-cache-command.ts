import { Command } from "effect/cli";
import { keysCommand, planCommand } from "./command.ts";
import { stepCommand } from "./step-command.ts";

// `warmbuild test-cache`: test targets keyed by their products (plan, keys), and CI steps keyed
// by their inputs (step).

export const testCacheCommand = Command.make("test-cache").pipe(
  Command.withDescription(
    "The test-result cache: skip test targets whose products, and steps whose inputs, " +
      "passed before",
  ),
  Command.withSubcommands([planCommand, keysCommand, stepCommand]),
);
