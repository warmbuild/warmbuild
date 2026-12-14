import { Clock, Effect } from "effect";
import { readAccount } from "@warmbuild/auth/credentials";
import type { DevPaths } from "../dev.ts";
import { searchPath } from "@warmbuild/core/environment-variables";
import { SOURCE_ROOT } from "@warmbuild/xcode/flags";
import {
  type Field,
  type Notice,
  noticesLines,
  Output,
  printLines,
  type Style,
} from "@warmbuild/core/terminal/output";
import { type Repo, repoOf } from "@warmbuild/xcode/worktrees";
import { ensureXcconfigInProfile, profileNotices, xcconfigExport } from "./shell-profile.ts";
import { xcodeRestartLine } from "../xcode-restart.ts";
import { projectLines } from "../status/fields.ts";
import type { StartOptions } from "./options.ts";

const isMac = process.platform === "darwin";

export const noCheckoutLine = (known: number) =>
  known
    ? `Not in a git checkout: keeping the ${known} linked repositor${known === 1 ? "y" : "ies"} ` +
      "(warmbuild status lists them)."
    : "Not in a git checkout, so no repository is linked yet: run warmbuild start (or warmbuild " +
      "link) in your repository.";

const sharesRepository = (worktree: string, repo: Repo) =>
  Effect.map(repoOf(worktree), (other) => other?.commonDir === repo.commonDir);

const otherWorktrees = (count: number) =>
  count > 0 ? `${count} other worktree${count === 1 ? "" : "s"}` : "future worktrees";

const conflictLines = (conflicts: ReadonlyArray<string>, style: Style) =>
  conflicts.length
    ? [
        style.warn("Not mapped (one name at two places, as many worktrees each): ") +
          conflicts.join(", "),
      ]
    : [];

export const repositoryFields = (
  checkout: string,
  repo: Repo,
  linked: {
    readonly worktrees: ReadonlyArray<string>;
    readonly projects: ReadonlyMap<string, string>;
    readonly conflicts: ReadonlyArray<string>;
  },
  style: Style,
) =>
  Effect.gen(function* () {
    const shared = yield* Effect.filter(linked.worktrees, (worktree) =>
      sharesRepository(worktree, repo),
    );
    const sharing = `and its ${otherWorktrees(shared.length - 1)}, each as ${SOURCE_ROOT} like CI`;
    const projects = projectLines(linked.projects, style);
    const fields: ReadonlyArray<Field> = [
      { label: "Repository", value: [checkout, style.dim(sharing)] },
      {
        label: "Projects",
        value: [
          ...(projects.length
            ? projects
            : ["none found yet (the daemon looks again every few seconds)"]),
          ...conflictLines(linked.conflicts, style),
        ],
      },
    ];
    return fields;
  });

export const xcconfigAdvice = (
  paths: DevPaths,
  include: { readonly included: boolean; readonly packages: ReadonlyArray<string> },
  options: StartOptions,
) =>
  Effect.gen(function* () {
    if (include.included && include.packages.length === 0) {
      const advice: Notice = {
        mark: "ok",
        text: "Xcode and xcodebuild read it through the project. Optional, for other projects:",
        command: xcconfigExport(paths.xcconfig),
      };
      return [advice];
    }
    const choice = options.profile ?? "print";
    const outcome = yield* ensureXcconfigInProfile(paths.xcconfig, choice, options.ask);
    const shells = yield* profileNotices(outcome, paths.xcconfig);
    if (!isMac) return shells;
    const restart = yield* xcodeRestartLine(paths);
    const xcode: ReadonlyArray<Notice> = restart ? [{ mark: "warn", text: restart }] : [];
    return [...shells, ...xcode];
  });

const notReadyNotice = (paths: DevPaths, ready: "starting" | "dead"): Notice =>
  ready === "starting"
    ? {
        mark: "warn",
        text:
          "warmbuild: the cache server is still starting; it turns the cache on by itself " +
          `when it is ready (warmbuild status shows it). See ${paths.log}`,
      }
    : {
        mark: "fail",
        text: "warmbuild: the cache server did not start; builds run without it. See " + paths.log,
      };

export const reportNotReady = (paths: DevPaths, ready: "starting" | "dead") =>
  Effect.gen(function* () {
    const { style } = yield* Output;
    yield* printLines(noticesLines(style, [notReadyNotice(paths, ready)]));
  });

export const accountParts = Effect.gen(function* () {
  const account = yield* readAccount();
  const now = yield* Clock.currentTimeMillis;
  if (account && account.expiresAt >= now) {
    const field: Field = { label: "Account", value: account.tenant };
    return { fields: [field], notices: [] };
  }
  const notice: Notice = {
    mark: "warn",
    text: "Not signed in: builds use only this Mac's cache. Run:",
    command: "warmbuild login",
  };
  return { fields: [], notices: [notice] };
});

export const pathNotices = (paths: DevPaths) =>
  Effect.gen(function* () {
    const path = yield* searchPath;
    const onPath = (path ?? "").split(":").includes(paths.bin);
    if (onPath) return [];
    const text = `The warmbuild command: add ${paths.bin} to PATH, or call ${paths.command}`;
    return [{ mark: "warn", text } satisfies Notice];
  });
