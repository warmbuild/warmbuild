import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { Console, Effect, Layer, Option } from "effect";
import { Command, Flag } from "effect/cli";
import { readCredentials } from "../Credentials.ts";
import type { TestKind } from "@warmbuild/api/TestStats";
import { CredentialSource, httpTransport, Transport, TransportError } from "../Transport.ts";
import { changedPaths, commitTree, githubRepository, headSha, repoRoot, resolveBase, testWorkflows, worktree } from "./Git.ts";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { schemeTargets } from "./Schemes.ts";
import { defaultOptions, packageTargets, runAll, select, swiftFilter, xcodebuildSelection, type Selection } from "./Select.ts";
import { formatTestStats } from "./TestStats.ts";

const DEFAULT_URL = "https://cache.warmbuild.dev";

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

export const markdown = (s: Selection, base: string): string => {
  const head = s.all
    ? `**Test selection:** every test runs: ${s.reason}.`
    : `**Test selection:** ${s.selectedTests} of ${s.totalTests} tests in ${s.files.length} file${s.files.length === 1 ? "" : "s"} (${s.reason}, compared with ${base}). The default branch runs everything.`;
  if (s.all || s.files.length === 0) return `${head}\n`;
  const why = (path: string) => {
    const w = s.why.get(path) ?? "";
    return w.includes("/") ? `reaches \`${w}\`` : w;
  };
  const rows = s.files.slice(0, 50).map((f) => `| \`${f.path}\` | ${f.tests} | ${why(f.path)} |`);
  return [head, "", "| Test file | Tests | Why |", "| --- | --: | --- |", ...rows, ...(s.files.length > 50 ? [`| … ${s.files.length - 50} more | | |`] : []), ""].join("\n");
};

const repeated = (name: string, description: string) => Flag.String(name).pipe(Flag.withDescription(description), Flag.atLeast(0));

// The slowest, flaky or failing tests from the repository's CI reports, read with the login token.
const testStatsOf = (repo: string, kind: TestKind, limit: number, asJson: boolean, flagUrl: string | undefined) => {
  const repository = process.env.GITHUB_ACTIONS ? undefined : githubRepository(repo);
  const work = Effect.gen(function* () {
    if (!process.env.GITHUB_ACTIONS && !repository) return yield* Effect.fail(new TransportError({ message: "this checkout has no GitHub origin", unavailable: false }));
    const tests = yield* (yield* Transport).tests(repository, kind, limit);
    yield* Console.log(asJson ? JSON.stringify(tests, null, 2) : formatTestStats(repository ?? process.env.GITHUB_REPOSITORY ?? "", kind, tests).join("\n"));
  });
  return Effect.gen(function* () {
    const stored = yield* readCredentials();
    const url = flagUrl || process.env.WARMBUILD_URL || stored?.cacheUrl || DEFAULT_URL;
    return yield* work.pipe(Effect.provide(httpTransport(url).pipe(Layer.provide(CredentialSource.fromEnv))));
  }).pipe(
    Effect.timeout("60 seconds"),
    Effect.catch((e) => Effect.sync(() => (process.stderr.write(`warmbuild: ${"message" in e ? e.message : String(e)}\n`), (process.exitCode = 1)))),
  );
};

export const testsCommand = Command.make(
  "tests",
  {
    changed: Flag.Boolean("changed").pipe(Flag.withDescription("Include uncommitted and untracked changes"), Flag.withDefault(false)),
    base: Flag.String("base").pipe(Flag.withDescription("Compare with the merge base of this ref (default: the remote's default branch)"), Flag.optional),
    repo: Flag.String("repo").pipe(Flag.withDescription("Repository directory"), Flag.withDefault(".")),
    format: Flag.Literals("format", ["xcodebuild", "swift", "json", "markdown"]).pipe(
      Flag.withDescription("xcodebuild: -only-testing arguments; swift: a `swift test --filter` pattern"),
      Flag.withDefault("xcodebuild" as const),
    ),
    depth: Flag.Int("depth").pipe(Flag.withDescription("References a test may follow to reach a changed file"), Flag.withDefault(defaultOptions.depth)),
    maxFiles: Flag.Int("max-files").pipe(Flag.withDescription("Run everything when more files change"), Flag.withDefault(defaultOptions.maxFiles)),
    ignore: repeated("ignore", "Changed paths that never affect tests (regular expression)"),
    target: repeated("target", "dir=Target, for a test directory not named after its target"),
    always: repeated("always", "Target or Target/Suite to run whatever changed"),
    sample: Flag.Finite("sample").pipe(Flag.withDescription("Share of the other test files to run anyway (0-1)"), Flag.withDefault(0)),
    hints: Flag.Boolean("hints").pipe(
      Flag.withDescription("Also run suites that failed or flaked on the default branch lately (asks Warmbuild; needs a login or a CI job)"),
      Flag.withDefault(true),
    ),
    url: Flag.String("url").pipe(Flag.withDescription("Cache API URL, for --hints"), Flag.optional),
    slow: Flag.Boolean("slow").pipe(Flag.withDescription("Instead: the slowest tests in this repository's recent CI jobs"), Flag.withDefault(false)),
    flaky: Flag.Boolean("flaky").pipe(Flag.withDescription("Instead: tests that failed and then passed on a retry in recent CI jobs"), Flag.withDefault(false)),
    failing: Flag.Boolean("failing").pipe(Flag.withDescription("Instead: tests that failed every run of a recent CI job"), Flag.withDefault(false)),
    json: Flag.Boolean("json").pipe(Flag.withDescription("Print JSON (the same as --format json)"), Flag.withDefault(false)),
    limit: Flag.Int("limit").pipe(Flag.withDescription("At most this many tests, with --slow, --flaky or --failing"), Flag.withDefault(20)),
    scheme: Flag.String("scheme").pipe(
      Flag.withDescription("The scheme xcodebuild tests: -only-testing names only its test targets (default: every test target of the project)"),
      Flag.optional,
    ),
    out: Flag.String("out").pipe(Flag.withDescription("Also write the selection as JSON here"), Flag.optional),
    summary: Flag.String("summary").pipe(Flag.withDescription("Append a Markdown summary to this file"), Flag.optional),
  },
  (o) =>
    Effect.gen(function* () {
      const repo = repoRoot(o.repo);
      const kinds = (["slow", "flaky", "failing"] as const).filter((k) => o[k]);
      if (kinds.length > 1) return yield* Effect.sync(() => (process.stderr.write("warmbuild: pass one of --slow, --flaky, --failing\n"), (process.exitCode = 2)));
      const format = o.json ? "json" : o.format;
      if (kinds.length === 1) return yield* testStatsOf(repo, kinds[0]!, o.limit, format === "json", Option.getOrUndefined(o.url));
      const base = resolveBase(repo, Option.getOrNull(o.base), process.env);
      const always = o.always.flatMap((a) => (a.startsWith("@") ? readFileSync(a.slice(1), "utf8").split("\n") : [a])).map((a) => a.trim()).filter(Boolean);
      const stored = yield* readCredentials();
      const url = Option.getOrUndefined(o.url) || process.env.WARMBUILD_URL || stored?.cacheUrl;
      if (o.hints && url) {
        const hints = yield* Effect.gen(function* () {
          return yield* (yield* Transport).testHints(process.env.GITHUB_ACTIONS ? undefined : githubRepository(repo));
        }).pipe(
          Effect.provide(httpTransport(url).pipe(Layer.provide(CredentialSource.fromEnv))),
          Effect.timeout("15 seconds"),
          Effect.catch((e) => Effect.sync(() => void process.stderr.write(`warmbuild: no hints from the default branch (${"message" in e ? e.message : String(e)})\n`)).pipe(Effect.as(null))),
        );
        if (hints) always.push(...hints.failing, ...hints.flaky);
      }
      const head = worktree(repo);
      let selection: Selection;
      if (!base) {
        selection = runAll(head, "no base commit to compare with");
      } else {
        const changed = changedPaths(repo, base.rev, o.changed);
        selection = select(commitTree(repo, base.rev), head, changed, {
          depth: o.depth,
          maxFiles: o.maxFiles,
          ignore: o.ignore.map((r) => new RegExp(r)),
          targets: new Map(o.target.map((t) => [t.slice(0, t.indexOf("=")).replace(/\/$/, ""), t.slice(t.indexOf("=") + 1)] as const)),
          sample: o.sample,
          seed: headSha(repo),
          always,
          testWorkflows: testWorkflows(repo, head),
        });
      }
      const readFile = (p: string) => {
        try {
          return existsSync(join(repo, p)) ? readFileSync(join(repo, p), "utf8") : null;
        } catch {
          return null;
        }
      };
      const scheme = schemeTargets(head.paths, readFile, Option.getOrUndefined(o.scheme));
      const xcode = xcodebuildSelection(selection, { targets: scheme.targets, packageTarget: packageTargets(head.paths, selection.files) });
      const baseName = base ? `${base.rev.slice(0, 10)} (${base.how})` : "nothing";
      if (Option.isSome(o.out)) writeFileSync(o.out.value, JSON.stringify(toRecord(selection, base?.rev ?? null)));
      if (Option.isSome(o.summary)) appendFileSync(o.summary.value, markdown(selection, baseName) + (xcode.reason ? `\nxcodebuild runs every test: ${xcode.reason}.\n` : ""));
      const note = selection.all
        ? `warmbuild: every test runs: ${selection.reason}`
        : `warmbuild: ${selection.selectedTests} of ${selection.totalTests} tests (${selection.reason}; base ${baseName})`;
      yield* Effect.sync(() => process.stderr.write(`${note}\n${xcode.reason ? `warmbuild: xcodebuild runs every test: ${xcode.reason}\n` : ""}`));
      switch (format) {
        case "xcodebuild":
          return yield* Console.log(xcode.args.join(" "));
        case "swift":
          return yield* Console.log(swiftFilter(selection) ?? "");
        case "json":
          return yield* Console.log(
            JSON.stringify(
              {
                ...toRecord(selection, base?.rev ?? null),
                xcodebuild: xcode.args,
                xcodebuildTests: xcode.tests,
                xcodebuildReason: xcode.reason,
                schemeTargets: scheme.targets ? [...scheme.targets].sort() : null,
                swiftFilter: swiftFilter(selection),
                files: selection.files.map((f) => ({ ...f, why: selection.why.get(f.path) ?? null })),
              },
              null,
              2,
            ),
          );
        case "markdown":
          return yield* Console.log(markdown(selection, baseName));
      }
    }),
).pipe(
  Command.withDescription(
    "Print the tests a change can reach, as xcodebuild -only-testing arguments; or, with --slow, --flaky or --failing, those tests from recent CI jobs",
  ),
);
