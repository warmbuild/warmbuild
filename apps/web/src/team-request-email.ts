// The email that tells support about a new Team plan request, through the Workers `send_email`
// binding (alchemy.run.ts, docs/runbook.md "Team plan requests"). The binding is optional: without
// it, or when a send fails, the request is still stored and the admin sees it on the Growth page.
import { Effect } from "effect";
import type { NewTeamRequest } from "./team-requests.ts";

/** The support inbox; the binding in alchemy.run.ts can deliver nowhere else. */
export const TEAM_REQUEST_RECIPIENT = "support@warmbuild.dev";

/** The only sender the binding allows: an address on the zone that has Email Routing. */
export const TEAM_REQUEST_SENDER = "team-requests@warmbuild.dev";

/** What the Worker needs from the binding: Cloudflare's `SendEmail`, or a fake in tests. */
export interface TeamRequestMailer {
  readonly send: (message: EmailMessageBuilder) => Promise<unknown>;
}

const line = (label: string, value: string) => `${label}: ${value || "–"}`;

const bodyOf = (id: string, request: NewTeamRequest) =>
  [
    "A new Team plan request from the pricing form.",
    "",
    line("Email", request.email),
    line("GitHub organization or repository", request.organization),
    line("Team size", request.size),
    line("Page", request.page),
    line("Request id", id),
    "",
    "Note:",
    request.note || "–",
    "",
    "Reply to this email to answer the requester directly.",
  ].join("\n");

/** Reply-To is the requester, so answering the notification answers them. */
export const teamRequestMessage = (id: string, request: NewTeamRequest): EmailMessageBuilder => ({
  from: { name: "Warmbuild", email: TEAM_REQUEST_SENDER },
  to: TEAM_REQUEST_RECIPIENT,
  replyTo: request.email,
  subject: `Team plan request from ${request.email}`,
  text: bodyOf(id, request),
});

/** Sends the notification if the binding is there. Never fails: a lost email only logs. */
export const notifyTeamRequest = Effect.fn("notifyTeamRequest")(function* (
  mailer: TeamRequestMailer | undefined,
  id: string,
  request: NewTeamRequest,
) {
  if (!mailer) {
    yield* Effect.logInfo(`team request ${id} stored; no TEAM_REQUEST_EMAIL binding, no email`);
    return false;
  }
  return yield* Effect.tryPromise(() => mailer.send(teamRequestMessage(id, request))).pipe(
    Effect.as(true),
    Effect.catch((error) =>
      Effect.logWarning(`team request ${id} stored; the email failed`, error).pipe(
        Effect.as(false),
      ),
    ),
  );
});
