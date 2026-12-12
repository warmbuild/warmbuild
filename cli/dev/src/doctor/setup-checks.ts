import { Effect } from "effect";
import { VERSION } from "@warmbuild/core/version";
import { readLastBuild, summarize } from "../builds/tracking.ts";
import { messageOf } from "../ci-fill/ci-fill.ts";
import { readRunningHash } from "../daemon/state.ts";
import type { DevPaths } from "../dev.ts";
import { xcconfigEnabled } from "../dev-xcconfig.ts";
import type { AccountSummary, Check, DoctorInput } from "./doctor.ts";
import { launchdXcconfig } from "../daemon/launchd-environment.ts";
import { programHash } from "../program-install.ts";
import { type ServerState, serverState } from "../daemon/server-state.ts";
import { compareVersions, latestVersion, releases } from "../update/update.ts";
import { type XcodeApp, xcodeApp } from "../xcode-restart.ts";
import { NIX_UPDATE_ADVICE, nixStoreProgram } from "../update/nix-store.ts";

const SELFTEST_TIMEOUT_MS = 5000;

const NOT_ANSWERING_FIX =
  "warmbuild start   (in your repository; the log is ~/.warmbuild/warmbuild.log)";
const NOT_RUNNING_DETAIL = "The cache server is not running: builds run without the cache.";
const STARTING_FIX = "warmbuild wait   (returns once the cache serves builds)";

const notServingCheck = (state: ServerState): Check =>
  state.kind === "starting"
    ? {
        id: "server",
        ok: false,
        detail:
          `The cache is starting (pid ${state.pid}): builds run without it until its server ` +
          "answers.",
        fix: STARTING_FIX,
      }
    : { id: "server", ok: false, detail: NOT_RUNNING_DETAIL, fix: NOT_ANSWERING_FIX };

const runningDetail = (state: ServerState & { readonly pid: number }) =>
  state.kind === "slow"
    ? `The cache server runs (pid ${state.pid}), version ${VERSION}, but took over ` +
      `${SELFTEST_TIMEOUT_MS / 1000} s to answer: this Mac is busy. Builds still use it.`
    : `The cache server runs (pid ${state.pid}), version ${VERSION}.`;

const serverStateOf = (input: DoctorInput) =>
  input.server
    ? Effect.succeed(input.server)
    : serverState(input.paths, {
        timeoutMs: SELFTEST_TIMEOUT_MS,
        ...(input.answers ? { answers: input.answers } : {}),
        ...(input.launchdPid ? { launchdPid: input.launchdPid } : {}),
      });

export const serverCheck = (input: DoctorInput) =>
  Effect.gen(function* () {
    const { paths } = input;
    const state = yield* serverStateOf(input);
    if (state.kind === "off" || state.kind === "starting") return notServingCheck(state);
    if ((yield* readRunningHash(paths)) !== (yield* programHash(paths))) {
      return {
        id: "server",
        ok: false,
        detail: "The cache server runs an older version than the one installed.",
        fix: "warmbuild start   (or wait: it restarts on the new version between builds)",
      } satisfies Check;
    }
    return { id: "server", ok: true, detail: runningDetail(state) } satisfies Check;
  });

const xcodeAppDetail = (app: XcodeApp | undefined) =>
  app === undefined
    ? "launchd gives the Xcode app the Warmbuild xcconfig when it opens."
    : `The open Xcode (pid ${app.pid}) builds with the Warmbuild xcconfig.`;

const launchdMissingCheck = (given: string | undefined): Check => ({
  id: "xcode-app",
  ok: false,
  detail:
    given === undefined
      ? "launchd gives apps no XCODE_XCCONFIG_FILE: builds in the Xcode app run without the " +
        "cache."
      : `launchd gives apps XCODE_XCCONFIG_FILE=${given}, not the Warmbuild xcconfig: builds in ` +
        "the Xcode app run without the cache.",
  fix: "warmbuild start   (then quit and reopen Xcode)",
});

const xcodeWithoutVariableCheck = (app: XcodeApp): Check => ({
  id: "xcode-app",
  ok: false,
  detail:
    `The open Xcode (pid ${app.pid}) has no XCODE_XCCONFIG_FILE: it was opened before ` +
    "Warmbuild started, and its builds run without the cache.",
  fix: "Quit and reopen Xcode.",
});

export const xcodeAppChecks = (input: DoctorInput) =>
  Effect.gen(function* () {
    const seams = input.launchdXcconfig !== undefined && input.xcodeApp !== undefined;
    if (process.platform !== "darwin" && !seams) return [];
    if (!(yield* xcconfigEnabled(input.paths))) return [];
    const given = yield* input.launchdXcconfig ?? launchdXcconfig;
    if (given !== input.paths.xcconfig) return [launchdMissingCheck(given)];
    const app = yield* input.xcodeApp ?? xcodeApp;
    if (app !== undefined && app.hasVariable === false) return [xcodeWithoutVariableCheck(app)];
    return [{ id: "xcode-app", ok: true, detail: xcodeAppDetail(app) } satisfies Check];
  });

const latestRelease = Effect.flatMap(releases, latestVersion);

export const versionCheck = (input: DoctorInput) =>
  Effect.gen(function* () {
    const latest = yield* input.latest ?? latestRelease;
    if (compareVersions(latest, VERSION) > 0) {
      const detail = `Warmbuild ${VERSION} is installed; ${latest} is out.`;
      const storeProgram = yield* nixStoreProgram();
      const fix = storeProgram ? `From Nix: ${NIX_UPDATE_ADVICE}` : "warmbuild update";
      return { id: "version", ok: false, detail, fix } satisfies Check;
    }
    const detail = `Warmbuild ${VERSION} is the latest release.`;
    return { id: "version", ok: true, detail } satisfies Check;
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed<Check>({
        id: "version",
        ok: true,
        skipped: true,
        detail: `Could not check the latest release: ${messageOf(error)}`,
      }),
    ),
  );

const dateOf = (time: number) => new Date(time).toLocaleDateString();

export const accountCheck = (account: AccountSummary | undefined, now: number): Check => {
  if (!account) {
    return {
      id: "account",
      ok: false,
      detail: "Not signed in: builds use only this Mac's cache, nothing from CI.",
      fix: "warmbuild login",
    };
  }
  if (account.expiresAt < now) {
    return {
      id: "account",
      ok: false,
      detail: `The token for ${account.tenant} expired on ${dateOf(account.expiresAt)}.`,
      fix: "warmbuild login",
    };
  }
  const detail = `Signed in to ${account.tenant} (token until ${dateOf(account.expiresAt)}).`;
  return { id: "account", ok: true, detail };
};

export const requestsCheck = (paths: DevPaths) =>
  Effect.gen(function* () {
    const last = yield* readLastBuild(paths);
    const failures = last ? summarize(last.counters).httpFailures : 0;
    if (failures === 0) return [];
    const check: Check = {
      id: "requests",
      ok: false,
      detail:
        `${failures} requests to Warmbuild failed in the last build (account not approved, ` +
        "offline, or Warmbuild down).",
      fix:
        "Look at ~/.warmbuild/warmbuild.log; if it says the account is not approved, ask for " +
        "approval on the dashboard.",
    };
    return [check];
  });
