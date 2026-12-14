import { Console, Effect, type Fiber } from "effect";
import { assignSlots } from "../linked/worktree-slots.ts";
import { currentDevPaths, type DevPaths } from "../dev.ts";
import { install } from "../program-install.ts";
import { readRepos } from "../linked/repos.ts";
import { scanLinked, writeLinked } from "../linked/worktrees.ts";
import { writeXcconfig } from "../dev-xcconfig.ts";
import { EXIT_ERROR, EXIT_OK, EXIT_TIMEOUT } from "@warmbuild/core/process/exit-codes";
import { quietly } from "@warmbuild/core/terminal/quiet";
import {
  type Field,
  fieldLines,
  headerLine,
  type Notice,
  noticesLines,
  Output,
  printLines,
  type Wait,
  waitingWith,
} from "@warmbuild/core/terminal/output";
import { syncLinkedIncludes } from "../include/local-includes.ts";
import { modeName } from "../cache-mode.ts";
import { type Starting, stillStartingLabel, waitForDaemon } from "../daemon/wait.ts";
import { linkHere } from "../linked/link.ts";
import { makePrivateDirectory } from "../private-directory.ts";
import type { CiFillState } from "../ci-fill/ci-fill.ts";
import { ciFillOf, lookUpCiFill } from "./ci-fill.ts";
import { NO_INCLUDE, projectInclude } from "./include.ts";
import { startDaemon } from "./launch.ts";
import {
  accountParts,
  noCheckoutLine,
  pathNotices,
  reportNotReady,
  repositoryFields,
  xcconfigAdvice,
} from "./notices.ts";
import type { StartOptions } from "./options.ts";

const STARTING_LABEL = "Starting the cache server…";

const startAndWait = Effect.fnUntraced(function* (
  paths: DevPaths,
  options: StartOptions,
  start: ReadonlyArray<string>,
  wait: Wait,
) {
  const started = yield* startDaemon(paths, options, start);
  if (!started) return "refused" as const;
  const slowStart = (starting: Starting) => wait.relabel(stillStartingLabel(starting));
  return yield* waitForDaemon(paths, wait.animates ? { slowStart } : {});
});

const onHeader = (write: boolean) =>
  ({ state: "on", title: "Warmbuild is", rest: ` (${modeName(write)}).` }) as const;

const startedExitCode = (paths: DevPaths, ready: "starting" | "dead") =>
  Effect.as(reportNotReady(paths, ready), ready === "starting" ? EXIT_TIMEOUT : EXIT_ERROR);

const rescanNow = (paths: DevPaths) =>
  Effect.gen(function* () {
    const linked = yield* scanLinked(paths);
    yield* writeLinked(paths, linked);
    const slots = yield* assignSlots(paths, linked.worktrees);
    yield* writeXcconfig(paths, true, linked.projects, slots);
    return linked;
  });

const sayNoCheckout = Effect.fnUntraced(function* (paths: DevPaths) {
  const repos = yield* readRepos(paths);
  yield* Console.log(noCheckoutLine(repos.length));
});

interface StartedCheckout {
  readonly paths: DevPaths;
  readonly options: StartOptions;
  readonly checkout: string | undefined;
  readonly repo: LinkedRepo | undefined;
  readonly ciFill: Fiber.Fiber<CiFillState | undefined> | undefined;
}

type LinkedRepo = NonNullable<Effect.Success<ReturnType<typeof linkHere>>>;

const startNotices = Effect.fnUntraced(function* (
  started: StartedCheckout,
  accountNotices: ReadonlyArray<Notice>,
) {
  const { paths, options, checkout, repo, ciFill } = started;
  const choice = options.include ?? "suggest";
  const include =
    checkout && repo
      ? yield* projectInclude(paths, checkout, repo.root, choice, options.ask)
      : NO_INCLUDE;
  const advice = yield* xcconfigAdvice(paths, include, options);
  const onPath = yield* pathNotices(paths);
  const ciNotices = ciFill ? yield* ciFillOf(ciFill) : [];
  return [...accountNotices, ...include.notices, ...advice, ...onPath, ...ciNotices];
});

const turnOn = Effect.fn("turnOn")(function* (options: StartOptions) {
  const { style } = yield* Output;
  const paths = yield* currentDevPaths;
  yield* makePrivateDirectory(paths.home);
  const installed = yield* install(paths);
  const repo = yield* linkHere(paths, process.cwd());
  const checkout = repo?.checkout;
  if (!checkout) yield* sayNoCheckout(paths);
  const ciFill = options.quiet ? undefined : yield* Effect.forkChild(lookUpCiFill(checkout));

  const ready = yield* waitingWith(STARTING_LABEL, (wait) =>
    startAndWait(paths, options, installed.launcher, wait),
  );
  if (ready === "refused") return EXIT_ERROR;
  if (ready !== "ready") return yield* startedExitCode(paths, ready);
  const linked = yield* rescanNow(paths);

  const account = yield* accountParts;
  const repository = checkout && repo ? yield* repositoryFields(checkout, repo, linked, style) : [];
  const xcconfig: Field = { label: "xcconfig", value: style.dim(paths.xcconfig) };
  yield* printLines([
    headerLine(style, onHeader(options.write)),
    "",
    ...fieldLines(style, [...account.fields, ...repository, xcconfig]),
  ]);
  yield* syncLinkedIncludes(linked.worktrees, paths.xcconfig, new Map());
  const notices = yield* startNotices({ paths, options, checkout, repo, ciFill }, account.notices);
  if (notices.length) yield* printLines(["", ...noticesLines(style, notices)]);
  return EXIT_OK;
});

const quietStartLine = (code: number, paths: DevPaths, write: boolean) => {
  if (code === EXIT_OK) return `Warmbuild: on (${modeName(write)})`;
  if (code === EXIT_TIMEOUT) return `Warmbuild: starting, not ready yet (see ${paths.log})`;
  return `Warmbuild: off, the cache server did not start (see ${paths.log})`;
};

export const devStart = Effect.fn("devStart")(function* (options: StartOptions) {
  if (!options.quiet) return yield* turnOn(options);
  const paths = yield* currentDevPaths;
  const include = options.include === "add" ? "add" : "suggest";
  const profile = options.profile === "add" ? "add" : "print";
  const code = yield* quietly(turnOn({ ...options, include, profile }));
  yield* Console.log(quietStartLine(code, paths, options.write));
  return code;
});
