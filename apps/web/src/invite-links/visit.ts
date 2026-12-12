import { recordEvent, visitOf } from "@warmbuild/backend/events";
import type { Env } from "../env.ts";
import { CODE, InviteLinks, linkStatus, normalizeCode } from "./invite-links.ts";
import { DASHBOARD, type Run } from "../routes.ts";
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

const rawCodeOf = (request: Request) => {
  try {
    return decodeURIComponent(new URL(request.url).pathname.slice("/r/".length)).replace(
      /\/+$/,
      "",
    );
  } catch {
    return "";
  }
};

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

export const inviteVisit = async (env: Env, request: Request, run: Run) => {
  const code = normalizeCode(rawCodeOf(request));
  const found = CODE.test(code) ? await run(InviteLinks.use((l) => l.byCode(code))) : undefined;
  const link = found && found._tag === "Some" ? found.value : undefined;
  const status = link ? linkStatus(link) : "unknown";
  recordEvent(env.EVENTS, {
    ...visitOf(request),
    path: "/r/",
    name: "invite_visit",
    invite: link?.code ?? (CODE.test(code) ? code : "invalid"),
    detail: status,
  });
  if (!link || status !== "active") return unusableLinkPage(status);
  const secure = env.PUBLIC_URL.startsWith("https:");
  const value = await signInvite(env.SESSION_SECRET, { code: link.code, visitedAt: Date.now() });
  const signedIn = readCookie(request, SIGNED_IN_HINT) === "1";
  return redirect(signedIn ? DASHBOARD : `/?invite=${encodeURIComponent(link.code)}`, [
    cookie(INVITE_COOKIE, value, { maxAge: INVITE_DAYS * DAY_SECONDS, secure }),
  ]);
};
