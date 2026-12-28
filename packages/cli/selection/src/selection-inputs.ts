import { Effect, FileSystem, Option, Schema } from "effect";
import { withCheckoutFiles } from "@warmbuild/core/checkout-files";
import type { Base } from "./git/base-commit.ts";
import { cacheUrl, defaultBranchHints, errorMessage } from "./ci-test-stats.ts";
import { changedPaths, commitTree, headSha, testWorkflows } from "./git/git.ts";
import { schemeTargets } from "./project/schemes.ts";
import { type Options, select, type Tree } from "./select.ts";
import type { SelectFlags, TestsFlags } from "./tests-flags.ts";

const SCHEME_FILE = /(^|\/)project\.yml$|\.xcscheme$|\.pbxproj$|\.xctestplan$/;

export class SelectionError extends Schema.TaggedError<SelectionError>()("SelectionError", {
  message: Schema.String,
}) {}

const unreadableAlwaysFile = (value: string, error: { readonly message: string }) =>
  new SelectionError({ message: `--always ${value}: ${error.message}` });

const alwaysListFile = Effect.fnUntraced(function* (value: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const read = fileSystem.readFileString(value.slice(1));
  const text = yield* read.pipe(Effect.mapError((error) => unreadableAlwaysFile(value, error)));
  return text.split("\n");
});

const alwaysEntry = (value: string) =>
  value.startsWith("@") ? alwaysListFile(value) : Effect.succeed([value]);

const alwaysEntries = Effect.fnUntraced(function* (values: ReadonlyArray<string>) {
  const lists = yield* Effect.forEach(values, alwaysEntry);
  return lists
    .flat()
    .map((entry) => entry.trim())
    .filter(Boolean);
});

const ignorePatterns = (patterns: ReadonlyArray<string>) =>
  Effect.forEach(patterns, (pattern) =>
    Effect.try({
      try: () => new RegExp(pattern),
      catch: (error) =>
        new SelectionError({ message: `--ignore ${pattern}: ${errorMessage(error)}` }),
    }),
  );

const targetOverride = (value: string) => {
  const separator = value.indexOf("=");
  const dir = value.slice(0, separator).replace(/\/$/, "");
  return [dir, value.slice(separator + 1)] as const;
};

export const selectionOptions = Effect.fn("selectionOptions")(function* (
  repo: string,
  head: Tree,
  always: ReadonlyArray<string>,
  flags: SelectFlags,
) {
  const ignore = yield* ignorePatterns(flags.ignore);
  const seed = yield* headSha(repo);
  const workflows = yield* testWorkflows(repo, head);
  const options: Options = {
    depth: flags.depth,
    maxFiles: flags.maxFiles,
    ignore,
    targets: new Map(flags.target.map(targetOverride)),
    sample: flags.sample,
    seed,
    always,
    testWorkflows: workflows,
  };
  return options;
});

export const selectAgainst = Effect.fn("selectAgainst")(function* (
  repo: string,
  base: Base,
  head: Tree,
  always: ReadonlyArray<string>,
  flags: SelectFlags,
) {
  const changed = yield* changedPaths(repo, base.rev, flags.changed);
  const baseTree = yield* commitTree(repo, base.rev);
  const options = yield* selectionOptions(repo, head, always, flags);
  return select(baseTree, head, changed, options);
});

export const schemeOf = (repo: string, head: Tree, scheme: string | undefined) =>
  withCheckoutFiles(
    repo,
    head.paths.filter((path) => SCHEME_FILE.test(path)),
    (read) => ({
      scheme: schemeTargets(head.paths, read, scheme),
      project: scheme ? schemeTargets(head.paths, read).targets : null,
    }),
  );

export const alwaysRun = (repo: string, options: TestsFlags) =>
  Effect.gen(function* () {
    const always = yield* alwaysEntries(options.always);
    const url = yield* cacheUrl(Option.getOrUndefined(options.url));
    if (!options.hints || !url) return always;
    const hints = yield* defaultBranchHints(repo, url);
    if (!hints) return always;
    return [...always, ...hints.failing, ...hints.flaky];
  });
