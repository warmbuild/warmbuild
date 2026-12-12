// The Worker bundles this file too, so it imports only setup.ts, which imports nothing.
import { SUPPORT_EMAIL } from "../setup.ts";

export const TEAM_REQUEST_ACTION = "/api/team-requests";

export const TEAM_REQUEST_ID = "team-request";

export const TEAM_REQUEST_PARAM = "team-request";

export const TEAM_REQUEST_LIMITS = {
  // RFC 5321: a 256-octet path minus its angle brackets.
  email: 254,
  // `owner/name` on GitHub is at most 39 + 1 + 100 characters; the rest leaves room for a URL.
  organization: 200,
  note: 2000,
} as const;

export const TEAM_SIZE_VALUES = ["1-5", "6-20", "21-100", "100+"] as const;
export type TeamSize = (typeof TEAM_SIZE_VALUES)[number];

export const TEAM_SIZE_LABELS: Record<TeamSize, string> = {
  "1-5": "1–5 developers",
  "6-20": "6–20 developers",
  "21-100": "21–100 developers",
  "100+": "More than 100 developers",
};

export const TEAM_REQUEST_COPY = {
  title: "Request the Team plan",
  intro:
    "Billing isn’t open yet, so we set up the Team plan with you by hand. " +
    "Tell us where to reach you and we reply within one working day.",
  submit: "Send request",
  sending: "Sending…",
  doneTitle: "Request sent",
  sentNotice: "Thanks — your Team plan request is in. We’ll reply within one working day.",
  error: `We couldn’t send your request. Try again, or write to ${SUPPORT_EMAIL}.`,
  invalidEmail: "Enter a work email address we can reply to.",
} as const;

export const teamRequestThanks = (email: string) =>
  `Thanks — we’ll reply to ${email} within one working day.`;
