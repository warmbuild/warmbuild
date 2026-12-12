import { resolve } from "node:path";
import { Command, Flag } from "effect/cli";
import { restorePackages, savePackages } from "@warmbuild/cas/package-cache";
import { url, workspace } from "./shared-flags.ts";

const restorePackagesCommand = Command.make("restore", { url, workspace }, (flags) =>
  restorePackages(resolve(flags.workspace), flags.url),
).pipe(Command.withDescription("Put the saved SourcePackages back before xcodebuild resolves"));

const jobStartFlag = Flag.Finite("since").pipe(
  Flag.withDescription("When the job started (Unix ms): only packages resolved after it"),
);

const savePackagesCommand = Command.make("save", { url, workspace, since: jobStartFlag }, (flags) =>
  savePackages(resolve(flags.workspace), flags.url, flags.since),
).pipe(Command.withDescription("Save the SourcePackages this job resolved, once per set of pins"));

export const packagesCommand = Command.make("packages").pipe(
  Command.withDescription("The Swift packages a fresh CI runner would resolve again"),
  Command.withSubcommands([restorePackagesCommand, savePackagesCommand]),
);
