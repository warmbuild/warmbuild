import { resolve } from "node:path";
import { Console, Duration, Effect, FileSystem, Option } from "effect";
import { environmentTransport } from "@warmbuild/cas/http-transport";
import {
  githubActionsSet,
  githubRepository as githubRepositoryVariable,
  inGitHubActions,
} from "@warmbuild/core/environment-variables";
import { crashLog, crashSummary } from "@warmbuild/crash/summary";
import { collect } from "@warmbuild/report/report";
import { readHistory } from "@warmbuild/report/report-history";
import { markdown } from "@warmbuild/report/report-summary";
import { typecheckAnnotations } from "@warmbuild/typecheck/summary";
import { defaultRoots } from "@warmbuild/xcode/derived-data";
import { Xcrun } from "@warmbuild/xcode/xcrun";
import { announceEnvironmentChange, uploadReport } from "./ci-report-github.ts";

export interface CiReportFlags {
  readonly url: string;
  readonly workspace: string;
  readonly since: number;
  readonly stats: Option.Option<string>;
  readonly out: Option.Option<string>;
  readonly summary: Option.Option<string>;
  readonly upload: boolean;
  readonly budget: number;
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

const appendLine = (file: string, text: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* fileSystem.writeFileString(file, `${text}\n`, { flag: "a" });
  });

export const collectCiReport = Effect.fn("collectCiReport")(function* (flags: CiReportFlags) {
  const fileSystem = yield* FileSystem.FileSystem;
  const workspacePath = resolve(flags.workspace);
  const report = yield* collect({
    since: flags.since,
    workspace: workspacePath,
    roots: yield* defaultRoots(workspacePath),
    statsFile: Option.getOrUndefined(flags.stats),
  }).pipe(Effect.provide(Xcrun.layer(Duration.seconds(Math.max(0, flags.budget)))));
  const builds = plural(report.builds.length, "build log");
  const tests = plural(report.tests.length, "result bundle");
  yield* Console.log(`warmbuild: CI report from ${builds} and ${tests}`);
  for (const problem of report.problems) yield* Console.log(`warmbuild: not read: ${problem}`);
  if (Option.isSome(flags.out))
    yield* fileSystem.writeFileString(flags.out.value, JSON.stringify(report));

  const transport = environmentTransport(flags.url);
  const shouldUpload = flags.upload && report.builds.length + report.tests.length > 0;
  const history = shouldUpload ? yield* readHistory(report).pipe(Effect.provide(transport)) : null;

  if (yield* inGitHubActions) {
    for (const annotation of typecheckAnnotations(report)) yield* Console.log(annotation);
  }
  yield* announceEnvironmentChange(report, history);
  const summaryFile = Option.getOrUndefined(flags.summary);
  if (summaryFile) yield* appendLine(summaryFile, markdown(report, undefined, history));
  for (const line of crashLog(report, yield* githubActionsSet)) yield* Console.log(line);

  const uploaded = shouldUpload
    ? yield* uploadReport(report, flags.url).pipe(
        Effect.provide(transport),
        Effect.catch((error) =>
          Console.log(
            `warmbuild: CI report not uploaded or crash history not read: ${error.message}`,
          ).pipe(Effect.as(undefined)),
        ),
      )
    : undefined;
  if (summaryFile && report.crashes?.length) {
    const repository = (yield* githubRepositoryVariable) ?? "";
    yield* appendLine(summaryFile, crashSummary(report, repository, uploaded));
  }
});
