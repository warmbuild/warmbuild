import { Flag } from "effect/cli";
import type { Option } from "effect";
import { defaultOptions } from "./select.ts";

export interface SelectFlags {
  readonly changed: boolean;
  readonly depth: number;
  readonly maxFiles: number;
  readonly ignore: ReadonlyArray<string>;
  readonly target: ReadonlyArray<string>;
  readonly sample: number;
}

export interface Outputs {
  readonly out: Option.Option<string>;
  readonly summary: Option.Option<string>;
}

export type Format = "xcodebuild" | "swift" | "json" | "markdown";

export type TestsFlags = SelectFlags &
  Outputs & {
    readonly repo: string;
    readonly base: Option.Option<string>;
    readonly format: Format;
    readonly always: ReadonlyArray<string>;
    readonly hints: boolean;
    readonly incremental: boolean;
    readonly baseline: Option.Option<string>;
    readonly url: Option.Option<string>;
    readonly slow: boolean;
    readonly flaky: boolean;
    readonly failing: boolean;
    readonly json: boolean;
    readonly limit: number;
    readonly scheme: Option.Option<string>;
  };

const repeated = (name: string, description: string) =>
  Flag.String(name).pipe(Flag.withDescription(description), Flag.atLeast(0));

export const flags = {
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
  incremental: Flag.Boolean("incremental").pipe(
    Flag.withDescription(
      "On a pull request, select against the last earlier push whose tests passed instead of " +
        "the merge base (asks Warmbuild which push that was; falls back to the merge base)",
    ),
    Flag.withDefault(false),
  ),
  baseline: Flag.String("baseline").pipe(
    Flag.withDescription(
      "With --incremental: the merge commit of the push to compare with, in place of asking",
    ),
    Flag.optional,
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
