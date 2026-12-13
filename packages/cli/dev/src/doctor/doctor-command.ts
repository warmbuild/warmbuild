import { Console, Effect } from "effect";
import { currentDevPaths, type DevPaths } from "../dev.ts";
import { checkLines, doctorSummary } from "./report.ts";
import { diagnose, type DoctorProgress } from "./doctor.ts";
import { EXIT_ERROR, EXIT_OK } from "@warmbuild/core/process/exit-codes";
import { Output, printLines, waiting } from "@warmbuild/core/terminal/output";

const diagnoseShowingProgress = (paths: DevPaths, network: boolean) =>
  Effect.gen(function* () {
    const { style } = yield* Output;
    const progress: DoctorProgress = {
      step: waiting,
      found: (checks) => printLines(checkLines(checks, style)),
    };
    const checks = yield* diagnose({ paths, cwd: process.cwd(), network, progress });
    yield* printLines(["", doctorSummary(checks, style)]);
    return checks;
  });

export const devDoctor = Effect.fn("devDoctor")(function* (options: {
  readonly json: boolean;
  readonly offline: boolean;
}) {
  const paths = yield* currentDevPaths;
  const network = !options.offline;
  const checks = options.json
    ? yield* diagnose({ paths, cwd: process.cwd(), network })
    : yield* diagnoseShowingProgress(paths, network);
  if (options.json) yield* Console.log(JSON.stringify(checks, null, 2));
  return checks.some((check) => !check.ok && !check.skipped) ? EXIT_ERROR : EXIT_OK;
});
