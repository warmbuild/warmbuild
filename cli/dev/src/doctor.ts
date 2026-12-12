import { Clock, Effect } from "effect";
import { type Account, readAccount } from "@warmbuild/auth/credentials";
import { type CiFill, ciFillState } from "./ci-fill.ts";
import type { DevPaths } from "./dev.ts";
import { derivedDataCheck, linkedChecks } from "./doctor-checkout-checks.ts";
import { ciChecks } from "./doctor-ci-checks.ts";
import { accountCheck, requestsCheck, serverCheck } from "./doctor-setup-checks.ts";
import { versionCheck, xcodeAppChecks } from "./doctor-setup-checks.ts";
import { type Surroundings, surroundingsOf } from "./doctor-surroundings.ts";
import { xcconfigCheck } from "./doctor-xcconfig-check.ts";
import type { LaunchdPid, ServerState } from "./server-state.ts";
import type { XcodeApp } from "./xcode-restart.ts";

export { type CiFillState, ciFillState } from "./ci-fill.ts";
export { ciFillNotices } from "./ci-fill-notices.ts";
export { checkLines, doctorSummary, firstProblem, fixParts, lowHitRate } from "./doctor-report.ts";

export interface Check {
  readonly id: string;
  readonly ok: boolean;
  readonly detail: string;
  readonly fix?: string;
  // Not checked (offline, no CI data): neither ok nor failing.
  readonly skipped?: boolean;
}

export const CI_TIMEOUT = "20 seconds";

export type AccountSummary = Pick<Account, "tenant" | "expiresAt">;

export interface DoctorInput {
  readonly paths: DevPaths;
  readonly cwd: string;
  readonly network: boolean;
  readonly answers?: (socket: string) => Effect.Effect<boolean>;
  readonly launchdPid?: LaunchdPid;
  readonly server?: ServerState;
  readonly launchdXcconfig?: Effect.Effect<string | undefined>;
  readonly xcodeApp?: Effect.Effect<XcodeApp | undefined>;
  readonly xcode?: Effect.Effect<string | undefined>;
  readonly xcodeDerivedData?: Effect.Effect<string | undefined>;
  readonly latest?: Effect.Effect<string, unknown>;
  readonly ci?: (repository: string) => Effect.Effect<CiFill | undefined, unknown>;
  // null: not signed in.
  readonly account?: AccountSummary | null;
  readonly progress?: DoctorProgress;
}

export interface DoctorProgress {
  readonly step: <A, E, R>(label: string, run: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  readonly found: (checks: ReadonlyArray<Check>) => Effect.Effect<void>;
}

const silentProgress: DoctorProgress = {
  step: (_label, run) => run,
  found: () => Effect.void,
};

const accountOf = (input: DoctorInput) =>
  Effect.gen(function* () {
    if (input.account !== undefined) return input.account ?? undefined;
    return yield* readAccount();
  });

const one = (check: Check): ReadonlyArray<Check> => [check];

const ciStep = (input: DoctorInput, around: Surroundings, account: AccountSummary | undefined) =>
  Effect.gen(function* () {
    const state = yield* ciFillState({
      checkout: around.checkout,
      signedIn: account !== undefined,
      timeout: CI_TIMEOUT,
      lookUp: input.ci,
      xcode: input.xcode,
    });
    return yield* ciChecks(state, around);
  });

export const diagnose = Effect.fn("diagnose")(function* (input: DoctorInput) {
  const progress = input.progress ?? silentProgress;
  const checked = <E, R>(label: string, run: Effect.Effect<ReadonlyArray<Check>, E, R>) =>
    progress.step(label, run).pipe(Effect.tap(progress.found));
  const known = (checks: ReadonlyArray<Check>) => Effect.as(progress.found(checks), checks);
  const now = yield* Clock.currentTimeMillis;
  const server = yield* checked("Checking the cache server…", Effect.map(serverCheck(input), one));
  const version = input.network
    ? yield* checked("Looking for a newer release…", Effect.map(versionCheck(input), one))
    : [];
  const account = yield* progress.step("Reading the sign-in…", accountOf(input));
  const signIn = yield* known([accountCheck(account, now)]);
  const requests = yield* checked("Reading the last build…", requestsCheck(input.paths));
  const around = yield* progress.step("Looking at this checkout…", surroundingsOf(input, now));
  const linked = yield* checked("Checking the linked worktrees…", linkedChecks(around));
  const xcconfig = yield* known([xcconfigCheck(around)]);
  const xcodeAppFound = yield* checked("Checking the Xcode app…", xcodeAppChecks(input));
  const derivedData = yield* checked(
    "Checking DerivedData…",
    Effect.map(derivedDataCheck(input, around), one),
  );
  const ci = input.network
    ? yield* checked("Asking Warmbuild about CI's last fill…", ciStep(input, around, account))
    : [];
  const checks: Array<Check> = [
    ...server,
    ...version,
    ...signIn,
    ...requests,
    ...linked,
    ...xcconfig,
    ...xcodeAppFound,
    ...derivedData,
    ...ci,
  ];
  return checks;
});
