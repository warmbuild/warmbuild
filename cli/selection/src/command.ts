import type { TestKind } from "@warmbuild/api/TestStats";
import { Console, Effect, FileSystem, Layer, Option, Schema } from "effect";
import { Command, Flag } from "effect/cli";
import { withCheckoutFiles } from "@warmbuild/core/checkout-files";
import { reportFailure } from "@warmbuild/core/command-failure";
import { readCredentials } from "@warmbuild/auth/credentials";
import {
  githubActionsSet,
  githubRepository as githubRepositoryVariable,
  warmbuildUrl,
} from "@warmbuild/core/environment-variables";
import { EXIT_USAGE } from "@warmbuild/core/exit-codes";
import { setExitCode } from "@warmbuild/core/process-signals";
import { CredentialSource } from "@warmbuild/cas/credential-source";
import { httpTransport } from "@warmbuild/cas/http-transport";
import { Transport, TransportError } from "@warmbuild/cas/transport";
import {
  type Base,
  changedPaths,
  commitTree,
  githubRepository,
  headSha,
  repoRoot,
  resolveBase,
  testWorkflows,
  worktree,
} from "./git.ts";
import { schemeTargets } from "./schemes.ts";
import {
  defaultOptions,
  packageTargets,
  runAll,
  select,
  type Selection,
  swiftFilter,
  type Tree,
  xcodebuildSelection,
} from "./select.ts";
import { formatTestStats } from "./test-stats.ts";

// `warmbuild tests`: the tests a change can reach, for the Action's main step and for a Mac; or,
// with --slow, --flaky or --failing, those tests from the repository's recent CI jobs.

const DEFAULT_URL = "https://cache.warmbuild.dev";
// Reading the test statistics is one request; a stuck one must not hold up the job.
const STATS_TIMEOUT = "60 seconds";
// Hints only add tests: a slow server must not delay the tests much, so selection goes on without.
const HINTS_TIMEOUT = "15 seconds";
// Rows of the summary table; the rest is counted in one line.
const SUMMARY_FILES = 50;

export class SelectionError extends Schema.TaggedError<SelectionError>()("SelectionError", {
  message: Schema.String,
}) {}

export interface SelectionRecord {
  readonly all: boolean;
  readonly reason: string;
  readonly base: string | null;
  readonly changed: number;
  readonly selectedTests: number;
  readonly totalTests: number;
  readonly ids: ReadonlyArray<string>;
  readonly targets: ReadonlyArray<string>;
}

export const toRecord = (s: Selection, base: string | null): SelectionRecord => ({
  all: s.all,
  reason: s.reason,
  base,
  changed: s.changed,
  selectedTests: s.selectedTests,
  totalTests: s.totalTests,
  ids: s.ids,
  targets: s.targets,
});

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

const summaryHead = (s: Selection, base: string) => {
  if (s.all) return `**Test selection:** every test runs: ${s.reason}.`;
  const files = plural(s.files.length, "file");
  return (
    `**Test selection:** ${s.selectedTests} of ${s.totalTests} tests in ${files} ` +
    `(${s.reason}, compared with ${base}). The default branch runs everything.`
  );
};

// Why a file was selected: a path it reaches, or what the selection says about it.
const whyText = (s: Selection, path: string) => {
  const why = s.why.get(path) ?? "";
  return why.includes("/") ? `reaches \`${why}\`` : why;
};

export const markdown = (s: Selection, base: string): string => {
  const head = summaryHead(s, base);
  if (s.all || s.files.length === 0) return `${head}\n`;
  const shown = s.files.slice(0, SUMMARY_FILES);
  const rows = shown.map((f) => `| \`${f.path}\` | ${f.tests} | ${whyText(s, f.path)} |`);
  const more = s.files.length - SUMMARY_FILES;
  const moreRow = more > 0 ? [`| … ${more} more | | |`] : [];
  const table = ["| Test file | Tests | Why |", "| --- | --: | --- |", ...rows, ...moreRow];
  return [head, "", ...table, ""].join("\n");
};

const errorMessage = (error: unknown) =>
  typeof error === "object" && error !== null && "message" in error
    ? String(error.message)
    : String(error);

const transportLayer = (url: string) =>
  httpTransport(url).pipe(Layer.provide(CredentialSource.fromEnv));

// --url, then WARMBUILD_URL, then the login's cache URL.
const cacheUrl = (flagUrl: string | undefined) =>
  Effect.gen(function* () {
    const stored = yield* readCredentials();
    return flagUrl || (yield* warmbuildUrl) || stored?.cacheUrl;
  });

// In a CI job the session names the repository; on a Mac it is this checkout's GitHub origin.
const askedRepository = (repo: string) =>
  Effect.gen(function* () {
    if (yield* githubActionsSet) return undefined;
    return yield* githubRepository(repo);
  });

// owner/name, as --repo of the other CI report commands takes it.
const REPOSITORY_NAME = /^[\w-]+\/[\w.-]+$/;

// --repo with --slow, --flaky or --failing: owner/name, or a checkout whose GitHub origin names
// the repository. A directory of that name wins, so `--repo app/ios` still reads a checkout.
const statsRepository = (repoFlag: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const isDirectory = yield* fileSystem.exists(repoFlag);
    if (REPOSITORY_NAME.test(repoFlag) && !isDirectory) return repoFlag;
    const checkout = yield* repoRoot(repoFlag).pipe(Effect.mapError(notACheckout));
    return yield* askedRepository(checkout);
  });

const notACheckout = () =>
  new TransportError({
    message: "pass --repo owner/name (this directory is not a git checkout)",
    unavailable: false,
  });

const printTestStats = (repoFlag: string, kind: TestKind, limit: number, asJson: boolean) =>
  Effect.gen(function* () {
    const repository = yield* statsRepository(repoFlag);
    const inCi = yield* githubActionsSet;
    if (!inCi && !repository) {
      const message = "this checkout has no GitHub origin";
      return yield* new TransportError({ message, unavailable: false });
    }
    const tests = yield* (yield* Transport).tests(repository, kind, limit);
    if (asJson) return yield* Console.log(JSON.stringify(tests, null, 2));
    const name = repository ?? (yield* githubRepositoryVariable) ?? "";
    yield* Console.log(formatTestStats(name, kind, tests).join("\n"));
  });

// The slowest, flaky or failing tests from the repository's CI reports, read with the login token.
const testStatsOf = (
  repo: string,
  kind: TestKind,
  limit: number,
  asJson: boolean,
  flagUrl: string | undefined,
) =>
  Effect.gen(function* () {
    const url = (yield* cacheUrl(flagUrl)) || DEFAULT_URL;
    const work = printTestStats(repo, kind, limit, asJson);
    return yield* work.pipe(Effect.provide(transportLayer(url)));
  }).pipe(
    Effect.timeout(STATS_TIMEOUT),
    Effect.catch((error) => reportFailure(errorMessage(error))),
  );

// Suites that failed or flaked on the default branch lately; null when the server cannot say.
const defaultBranchHints = (repo: string, url: string) =>
  Effect.gen(function* () {
    const repository = yield* askedRepository(repo);
    return yield* (yield* Transport).testHints(repository);
  }).pipe(
    Effect.provide(transportLayer(url)),
    Effect.timeout(HINTS_TIMEOUT),
    Effect.catch((error) =>
      Console.error(`warmbuild: no hints from the default branch (${errorMessage(error)})`).pipe(
        Effect.as(null),
      ),
    ),
  );

// --always values; `@file` reads one per line from a file.
const alwaysEntries = (values: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const lists = yield* Effect.forEach(values, (value) => {
      if (!value.startsWith("@")) return Effect.succeed([value]);
      const file = value.slice(1);
      return fileSystem.readFileString(file).pipe(
        Effect.map((text) => text.split("\n")),
        Effect.mapError(
          (error) => new SelectionError({ message: `--always ${value}: ${error.message}` }),
        ),
      );
    });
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

// `dir=Target`: a test directory not named after its target.
const targetOverride = (value: string) => {
  const separator = value.indexOf("=");
  const dir = value.slice(0, separator).replace(/\/$/, "");
  return [dir, value.slice(separator + 1)] as const;
};

interface SelectFlags {
  readonly changed: boolean;
  readonly depth: number;
  readonly maxFiles: number;
  readonly ignore: ReadonlyArray<string>;
  readonly target: ReadonlyArray<string>;
  readonly sample: number;
}

const selectAgainst = (
  repo: string,
  base: Base,
  head: Tree,
  always: ReadonlyArray<string>,
  flags: SelectFlags,
) =>
  Effect.gen(function* () {
    const changed = yield* changedPaths(repo, base.rev, flags.changed);
    const baseTree = yield* commitTree(repo, base.rev);
    return select(baseTree, head, changed, {
      depth: flags.depth,
      maxFiles: flags.maxFiles,
      ignore: yield* ignorePatterns(flags.ignore),
      targets: new Map(flags.target.map(targetOverride)),
      sample: flags.sample,
      seed: yield* headSha(repo),
      always,
      testWorkflows: yield* testWorkflows(repo, head),
    });
  });

// Files a scheme lookup reads first: XcodeGen specs, shared schemes, Xcode projects, test plans.
const SCHEME_FILE = /(^|\/)project\.yml$|\.xcscheme$|\.pbxproj$|\.xctestplan$/;

// The scheme's test targets, and every test target the project declares.
const schemeOf = (repo: string, head: Tree, scheme: string | undefined) =>
  withCheckoutFiles(
    repo,
    head.paths.filter((path) => SCHEME_FILE.test(path)),
    (read) => ({
      scheme: schemeTargets(head.paths, read, scheme),
      project: scheme ? schemeTargets(head.paths, read).targets : null,
    }),
  );

interface Outputs {
  readonly out: Option.Option<string>;
  readonly summary: Option.Option<string>;
}

const writeOutputs = (
  outputs: Outputs,
  selection: Selection,
  base: Base | null,
  baseName: string,
  xcodeReason: string | null,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    if (Option.isSome(outputs.out)) {
      const record = JSON.stringify(toRecord(selection, base?.rev ?? null));
      yield* fileSystem.writeFileString(outputs.out.value, record);
    }
    if (Option.isSome(outputs.summary)) {
      const note = xcodeReason ? `\nxcodebuild runs every test: ${xcodeReason}.\n` : "";
      const text = markdown(selection, baseName) + note;
      yield* fileSystem.writeFileString(outputs.summary.value, text, { flag: "a" });
    }
  });

const announce = (selection: Selection, baseName: string, xcodeReason: string | null) =>
  Effect.gen(function* () {
    const counts = `${selection.selectedTests} of ${selection.totalTests} tests`;
    const note = selection.all
      ? `warmbuild: every test runs: ${selection.reason}`
      : `warmbuild: ${counts} (${selection.reason}; base ${baseName})`;
    yield* Console.error(note);
    if (xcodeReason) yield* Console.error(`warmbuild: xcodebuild runs every test: ${xcodeReason}`);
  });

type Format = "xcodebuild" | "swift" | "json" | "markdown";

interface Printed {
  readonly selection: Selection;
  readonly base: Base | null;
  readonly baseName: string;
  readonly xcode: ReturnType<typeof xcodebuildSelection>;
  readonly schemeTargets: ReadonlySet<string> | null;
}

const jsonView = (printed: Printed) => {
  const { selection, xcode } = printed;
  return {
    ...toRecord(selection, printed.base?.rev ?? null),
    xcodebuild: xcode.args,
    xcodebuildTests: xcode.tests,
    xcodebuildReason: xcode.reason,
    schemeTargets: printed.schemeTargets ? [...printed.schemeTargets].sort() : null,
    swiftFilter: swiftFilter(selection),
    files: selection.files.map((f) => ({ ...f, why: selection.why.get(f.path) ?? null })),
  };
};

const printSelection = (format: Format, printed: Printed) => {
  switch (format) {
    case "xcodebuild":
      return Console.log(printed.xcode.args.join(" "));
    case "swift":
      return Console.log(swiftFilter(printed.selection) ?? "");
    case "json":
      return Console.log(JSON.stringify(jsonView(printed), null, 2));
    case "markdown":
      return Console.log(markdown(printed.selection, printed.baseName));
  }
};

const repeated = (name: string, description: string) =>
  Flag.String(name).pipe(Flag.withDescription(description), Flag.atLeast(0));

const flags = {
  changed: Flag.Boolean("changed").pipe(
    Flag.withDescription("Include uncommitted and untracked changes"),
    Flag.withDefault(false),
  ),
  base: Flag.String("base").pipe(
    Flag.withDescription(
      "Compare with the merge base of this ref (default: the remote's default branch)",
    ),
    Flag.optional,
  ),
  repo: Flag.String("repo").pipe(
    Flag.withDescription(
      "Repository directory; with --slow, --flaky or --failing also owner/name (default: .)",
    ),
    Flag.withDefault("."),
  ),
  format: Flag.Literals("format", ["xcodebuild", "swift", "json", "markdown"]).pipe(
    Flag.withDescription(
      "xcodebuild: -only-testing arguments; swift: a `swift test --filter` pattern",
    ),
    Flag.withDefault("xcodebuild" as const),
  ),
  depth: Flag.Int("depth").pipe(
    Flag.withDescription("References a test may follow to reach a changed file"),
    Flag.withDefault(defaultOptions.depth),
  ),
  maxFiles: Flag.Int("max-files").pipe(
    Flag.withDescription("Run everything when more files change"),
    Flag.withDefault(defaultOptions.maxFiles),
  ),
  ignore: repeated("ignore", "Changed paths that never affect tests (regular expression)"),
  target: repeated("target", "dir=Target, for a test directory not named after its target"),
  always: repeated("always", "Target or Target/Suite to run whatever changed"),
  sample: Flag.Finite("sample").pipe(
    Flag.withDescription("Share of the other test files to run anyway (0-1)"),
    Flag.withDefault(0),
  ),
  hints: Flag.Boolean("hints").pipe(
    Flag.withDescription(
      "Also run suites that failed or flaked on the default branch lately " +
        "(asks Warmbuild; needs a login or a CI job). On by default; --no-hints turns it off",
    ),
    Flag.withDefault(true),
  ),
  url: Flag.String("url").pipe(Flag.withDescription("Cache API URL, for --hints"), Flag.optional),
  slow: Flag.Boolean("slow").pipe(
    Flag.withDescription("Instead: the slowest tests in this repository's recent CI jobs"),
    Flag.withDefault(false),
  ),
  flaky: Flag.Boolean("flaky").pipe(
    Flag.withDescription(
      "Instead: tests that passed on a retry, or failed in some recent CI jobs and passed in " +
        "others",
    ),
    Flag.withDefault(false),
  ),
  failing: Flag.Boolean("failing").pipe(
    Flag.withDescription("Instead: tests that failed every run of a recent CI job"),
    Flag.withDefault(false),
  ),
  json: Flag.Boolean("json").pipe(
    Flag.withDescription("Print JSON (the same as --format json)"),
    Flag.withDefault(false),
  ),
  limit: Flag.Int("limit").pipe(
    Flag.withDescription("At most this many tests, with --slow, --flaky or --failing"),
    Flag.withDefault(20),
  ),
  scheme: Flag.String("scheme").pipe(
    Flag.withDescription(
      "The scheme xcodebuild tests: -only-testing names only its test targets " +
        "(default: every test target of the project)",
    ),
    Flag.optional,
  ),
  out: Flag.String("out").pipe(
    Flag.withDescription("Also write the selection as JSON here"),
    Flag.optional,
  ),
  summary: Flag.String("summary").pipe(
    Flag.withDescription("Append a Markdown summary to this file"),
    Flag.optional,
  ),
};

type TestsFlags = SelectFlags &
  Outputs & {
    readonly repo: string;
    readonly base: Option.Option<string>;
    readonly format: Format;
    readonly always: ReadonlyArray<string>;
    readonly hints: boolean;
    readonly url: Option.Option<string>;
    readonly slow: boolean;
    readonly flaky: boolean;
    readonly failing: boolean;
    readonly json: boolean;
    readonly limit: number;
    readonly scheme: Option.Option<string>;
  };

const STAT_KINDS = ["slow", "flaky", "failing"] as const;

// --always, plus the default branch's failing and flaky suites when the server is asked.
const alwaysRun = (repo: string, options: TestsFlags) =>
  Effect.gen(function* () {
    const always = yield* alwaysEntries(options.always);
    const url = yield* cacheUrl(Option.getOrUndefined(options.url));
    if (!options.hints || !url) return always;
    const hints = yield* defaultBranchHints(repo, url);
    if (!hints) return always;
    return [...always, ...hints.failing, ...hints.flaky];
  });

const selectTests = (repo: string, options: TestsFlags, format: Format) =>
  Effect.gen(function* () {
    const base = yield* resolveBase(repo, Option.getOrNull(options.base));
    const always = yield* alwaysRun(repo, options);
    const head = yield* worktree(repo);
    const selection = base
      ? yield* selectAgainst(repo, base, head, always, options)
      : runAll(head, "no base commit to compare with");
    const { scheme, project } = yield* schemeOf(repo, head, Option.getOrUndefined(options.scheme));
    const packageTarget = packageTargets(head.paths, selection.files);
    const scope = { targets: scheme.targets, projectTargets: project, packageTarget };
    const xcode = xcodebuildSelection(selection, scope);
    const baseName = base ? `${base.rev.slice(0, 10)} (${base.how})` : "nothing";
    yield* writeOutputs(options, selection, base, baseName, xcode.reason);
    yield* announce(selection, baseName, xcode.reason);
    const printed: Printed = { selection, base, baseName, xcode, schemeTargets: scheme.targets };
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
