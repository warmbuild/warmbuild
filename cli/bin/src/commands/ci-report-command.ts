import { Duration } from "effect";
import { Command, Flag } from "effect/cli";
import { DEFAULT_XCRUN_BUDGET } from "@warmbuild/xcode/xcrun";
import { collectCiReport } from "./ci-report-collect.ts";
import { stats, url, workspace } from "./shared-flags.ts";

const ciReportFlags = {
  url,
  workspace,
  since: Flag.Finite("since").pipe(
    Flag.withDescription("Only builds and tests after this time (Unix ms)"),
    Flag.withDefault(0),
  ),
  stats,
  out: Flag.String("out").pipe(Flag.withDescription("Write the report JSON here"), Flag.optional),
  summary: Flag.String("summary").pipe(
    Flag.withDescription("Append the Markdown summary to this file"),
    Flag.optional,
  ),
  upload: Flag.Boolean("upload").pipe(
    Flag.withDescription("Send the report to Warmbuild"),
    Flag.withDefault(false),
  ),
  budget: Flag.Finite("budget").pipe(
    Flag.withDescription(
      "Seconds the result bundles may take to read in total (xcresulttool); what does not fit " +
        "is skipped and named",
    ),
    Flag.withDefault(Duration.toSeconds(DEFAULT_XCRUN_BUDGET)),
  ),
};

export const ciReportCommand = Command.make("ci-report", ciReportFlags, collectCiReport).pipe(
  Command.withDescription("Collect where the job's time went from Xcode's logs and result bundles"),
);
