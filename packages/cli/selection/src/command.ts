import { Console, Effect, Option } from "effect";
import { Command } from "effect/cli";
import { reportFailure } from "@warmbuild/core/process/command-failure";
import { EXIT_USAGE } from "@warmbuild/core/process/exit-codes";
import { setExitCode } from "@warmbuild/core/process/signals";
import { testStatsOf } from "./ci-test-stats.ts";
import { repoRoot, resolveBase, worktree } from "./git/git.ts";
import { chooseSelection } from "./incremental/incremental.ts";
import { alwaysRun, schemeOf } from "./selection-inputs.ts";
import { announce, type Printed, printSelection, writeOutputs } from "./selection-output.ts";
import { type Format, flags, type TestsFlags } from "./tests-flags.ts";
import { packageTargets, xcodebuildSelection } from "./xcodebuild-selection.ts";

const STAT_KINDS = ["slow", "flaky", "failing"] as const;

const selectTests = (repo: string, options: TestsFlags, format: Format) =>
  Effect.gen(function* () {
    const base = yield* resolveBase(repo, Option.getOrNull(options.base));
    const always = yield* alwaysRun(repo, options);
    const head = yield* worktree(repo);
    const chosen = yield* chooseSelection(repo, base, head, always, options);
    const { selection, note } = chosen;
    const { scheme, project } = yield* schemeOf(repo, head, Option.getOrUndefined(options.scheme));
    const packageTarget = packageTargets(head.paths, selection.files);
    const scope = { targets: scheme.targets, projectTargets: project, packageTarget };
    const xcode = xcodebuildSelection(selection, scope);
    const used = chosen.base;
    const baseName = used ? `${used.rev.slice(0, 10)} (${used.how})` : "nothing";
    const baseline = note?.rev ?? null;
    yield* writeOutputs(options, { selection, base: used, baseName, baseline, note }, xcode.reason);
    yield* announce(selection, baseName, note, xcode.reason);
    const printed: Printed = {
      selection,
      base: used,
      baseName,
      baseline,
      note,
      xcode,
      schemeTargets: scheme.targets,
    };
    yield* printSelection(format, printed);
  });

const runTests = (options: TestsFlags) =>
  Effect.gen(function* () {
    const kinds = STAT_KINDS.filter((kind) => options[kind]);
    if (kinds.length > 1) {
      yield* Console.error("warmbuild: pass one of --slow, --flaky, --failing");
      return yield* setExitCode(EXIT_USAGE);
    }
    const format = options.json ? "json" : options.format;
    const [kind] = kinds;
    if (kind) {
      const flagUrl = Option.getOrUndefined(options.url);
      return yield* testStatsOf(options.repo, kind, options.limit, format === "json", flagUrl);
    }
    const repo = yield* repoRoot(options.repo);
    yield* selectTests(repo, options, format);
  }).pipe(
    Effect.catchTags({
      GitError: (error) => reportFailure(error.message),
      SelectionError: (error) => reportFailure(error.message),
      PlatformError: (error) => reportFailure(error.message),
    }),
  );

export const testsCommand = Command.make("tests", flags, runTests).pipe(
  Command.withDescription(
    "Print the tests a change can reach, as xcodebuild -only-testing arguments; or, with " +
      "--slow, --flaky or --failing, those tests from recent CI jobs",
  ),
);
