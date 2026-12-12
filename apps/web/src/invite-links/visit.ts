import { visitOf } from "@warmbuild/backend/events";
import { Effect, Option } from "effect";
import { WebConfig } from "../config.ts";
import { CODE, InviteLinks, type LinkRow, linkStatus, normalizeCode } from "./invite-links.ts";
import { ProductEvents } from "../product-events.ts";
import { DASHBOARD, webRoute } from "../routes.ts";
import { page, redirect } from "../server-page.ts";
import {
  cookie,
  INVITE_COOKIE,
  INVITE_DAYS,
  readCookie,
  SIGNED_IN_HINT,
  signInvite,
} from "../sessions.ts";

const DAY_SECONDS = 86_400;
const VISIT_PREFIX = "/r/";

const rawCodeOf = (request: Request) =>
  Effect.try(() =>
    decodeURIComponent(new URL(request.url).pathname.slice(VISIT_PREFIX.length)),
  ).pipe(
    Effect.map((code) => code.replace(/\/+$/, "")),
    Effect.orElseSucceed(() => ""),
  );

const unusableReason = (status: string) => {
  if (status === "expired") return "has expired";
  if (status === "exhausted") return "has been used by as many accounts as it allows";
  if (status === "disabled") return "is no longer active";
  return "is not one we know";
};

const unusableLinkPage = (status: string) =>
  page(
    status === "unknown" ? 404 : 410,
    "This invite link can’t be used",
    `The link ${unusableReason(status)}. You can still sign up: install the GitHub App and your account is set up as usual.`,
    {
      href: `/auth/github/login?next=${encodeURIComponent(DASHBOARD)}`,
      label: "Sign up with GitHub",
    },
    { "cache-control": "no-store" },
  );

const linkByCode = (code: string) =>
  CODE.test(code)
    ? InviteLinks.use((links) => links.byCode(code)).pipe(Effect.orDie)
    : Effect.succeedNone;

const rememberInvite = (request: Request, link: LinkRow) =>
  Effect.gen(function* () {
    const config = yield* WebConfig;
    const value = yield* signInvite(config.sessionSecret, {
      code: link.code,
      visitedAt: Date.now(),
    });
    const signedIn = readCookie(request, SIGNED_IN_HINT) === "1";
    return redirect(signedIn ? DASHBOARD : `/?invite=${encodeURIComponent(link.code)}`, [
      cookie(INVITE_COOKIE, value, {
        maxAge: INVITE_DAYS * DAY_SECONDS,
        secure: config.secureCookies,
      }),
    ]);
  });

export const inviteVisit = webRoute((request) =>
  Effect.gen(function* () {
    const events = yield* ProductEvents;
    const code = normalizeCode(yield* rawCodeOf(request));
    const link = Option.getOrUndefined(yield* linkByCode(code));
    const status = link ? linkStatus(link) : "unknown";
    yield* events.record({
      ...visitOf(request),
      path: VISIT_PREFIX,
      name: "invite_visit",
      invite: link?.code ?? (CODE.test(code) ? code : "invalid"),
      detail: status,
    });
    if (!link || status !== "active") return unusableLinkPage(status);
    return yield* rememberInvite(request, link);
  }),
);
