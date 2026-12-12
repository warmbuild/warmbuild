// `?preview` scenarios:
//   (none)      the site admin with three accounts and 34 accounts to approve
//   member      a member of one approved account
//   pending     a pending account, app not installed, over its storage quota
//   empty       no accounts, no tokens, no reports, nothing in the admin lists
//   error       every call after /api/me fails
//   loading     every call after /api/me never answers
//   first-run   the setup pull request ran against an empty cache; nothing filled it yet
//   filled      a push to main filled the cache; no run read from it yet
//   first-warm  the first pull request that read the cache, 7:58 → 3:41
import { Effect } from "effect";

export const scenario = new URLSearchParams(window.location.search).get("preview") || "admin";
export const empty = scenario === "empty";
const SETUP_SCENARIOS = ["first-run", "filled", "first-warm"];
export const setup = SETUP_SCENARIOS.includes(scenario);

export const NOW = Date.UTC(2026, 10, 12, 15, 30);
export const DAY = 86_400_000;
export const GB = 1e9;

export const REPO = "acme-ios/app";
export const LONG = "northwind-mobile-platform-infrastructure-and-release-engineering";

export type TenantParams = { params: { tenantId: string; tokenId?: string } };

const LOADING_STATE_DELAY_MS = 350;

export const answer = <A>(
  value: () => A,
  ms = LOADING_STATE_DELAY_MS,
): Effect.Effect<A, unknown> => {
  if (scenario === "loading") return Effect.never;
  if (scenario === "error")
    return Effect.fail({
      _tag: "Unavailable",
      message: "The dashboard API did not answer (503). Try again in a minute.",
    }).pipe(Effect.delay(ms));
  return Effect.sync(value).pipe(Effect.delay(ms));
};
