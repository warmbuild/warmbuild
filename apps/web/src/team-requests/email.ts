import { Context, Effect, Layer, Option } from "effect";
import { TeamRequestEmailBinding } from "../bindings.ts";
import type { NewTeamRequest } from "./team-requests.ts";

// The binding in alchemy.run.ts can deliver nowhere else.
export const TEAM_REQUEST_RECIPIENT = "support@warmbuild.dev";

// The only sender the binding allows: an address on the zone that has Email Routing.
export const TEAM_REQUEST_SENDER = "team-requests@warmbuild.dev";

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

export const teamRequestMessage = (id: string, request: NewTeamRequest): EmailMessageBuilder => ({
  from: { name: "Warmbuild", email: TEAM_REQUEST_SENDER },
  to: TEAM_REQUEST_RECIPIENT,
  replyTo: request.email,
  subject: `Team plan request from ${request.email}`,
  text: bodyOf(id, request),
});

const notConfigured = (id: string) =>
  Effect.logInfo(`team request ${id} stored; no TEAM_REQUEST_EMAIL binding, no email`).pipe(
    Effect.as(false),
  );

const sendWith = (mailer: TeamRequestMailer) => (id: string, request: NewTeamRequest) =>
  Effect.tryPromise(() => mailer.send(teamRequestMessage(id, request))).pipe(
    Effect.as(true),
    Effect.catch((error) =>
      Effect.logWarning(`team request ${id} stored; the email failed`, error).pipe(
        Effect.as(false),
      ),
    ),
  );

export class TeamRequestNotifier extends Context.Service<
  TeamRequestNotifier,
  { readonly notify: (id: string, request: NewTeamRequest) => Effect.Effect<boolean> }
>()("warmbuild/TeamRequestNotifier") {
  static readonly layer = Layer.unwrap(
    TeamRequestEmailBinding.useSync((mailer) =>
      Layer.succeed(TeamRequestNotifier, {
        notify: Option.match(mailer, { onNone: () => notConfigured, onSome: sendWith }),
      }),
    ),
  );
}
