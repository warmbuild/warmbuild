import type { TeamRequest } from "@warmbuild/api";
import { randomToken } from "@warmbuild/backend/crypto";
import { Context, Effect, Layer, Schema } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";
import { TEAM_REQUEST_LIMITS, TEAM_SIZE_VALUES } from "../../ui/content/pricing/team-request.ts";

const USER_AGENT_MAX_LENGTH = 512;

const PAGE_MAX_LENGTH = 200;

// Loose on purpose: it catches a typo and keeps the address safe in an email header; delivery is
// the real check.
const EMAIL_PATTERN = /^[^\s@<>()",;:]+@[^\s@<>()",;:.]+(\.[^\s@<>()",;:.]+)+$/;

const capped = (maxLength: number) => Schema.Trim.check(Schema.isMaxLength(maxLength));

export const TeamRequestEmail = Schema.Trim.check(
  Schema.isMaxLength(TEAM_REQUEST_LIMITS.email),
  Schema.isPattern(EMAIL_PATTERN),
);

export const TeamRequestInput = Schema.Struct({
  email: TeamRequestEmail,
  organization: Schema.optionalKey(capped(TEAM_REQUEST_LIMITS.organization)),
  size: Schema.optionalKey(Schema.Literals(["", ...TEAM_SIZE_VALUES])),
  note: Schema.optionalKey(capped(TEAM_REQUEST_LIMITS.note)),
});
export type TeamRequestInput = typeof TeamRequestInput.Type;

export interface NewTeamRequest {
  readonly email: string;
  readonly organization: string;
  readonly size: string;
  readonly note: string;
  readonly page: string;
  readonly userAgent: string;
}

const TeamRequestRow = Schema.Struct({
  id: Schema.String,
  created_at: Schema.Number,
  email: Schema.String,
  organization: Schema.String,
  size: Schema.String,
  note: Schema.String,
  page: Schema.String,
  user_agent: Schema.String,
});
type TeamRequestRow = typeof TeamRequestRow.Type;

export const pageOf = (referer: string | null, ownOrigin: string) => {
  if (!referer) return "";
  try {
    const url = new URL(referer);
    if (url.origin !== ownOrigin) return "";
    return (url.pathname + url.search).slice(0, PAGE_MAX_LENGTH);
  } catch {
    return "";
  }
};

export const newTeamRequest = (input: TeamRequestInput, request: Request): NewTeamRequest => ({
  email: input.email,
  organization: input.organization ?? "",
  size: input.size ?? "",
  note: input.note ?? "",
  page: pageOf(request.headers.get("referer"), new URL(request.url).origin),
  userAgent: (request.headers.get("user-agent") ?? "").slice(0, USER_AGENT_MAX_LENGTH),
});

export const teamRequestView = (row: TeamRequestRow): TeamRequest => ({
  id: row.id,
  createdAt: row.created_at,
  email: row.email,
  organization: row.organization,
  size: row.size,
  note: row.note,
  page: row.page,
  userAgent: row.user_agent,
});

export class TeamRequestStoreError extends Schema.TaggedError<TeamRequestStoreError>()(
  "TeamRequestStoreError",
  { cause: Schema.Defect() },
) {}

const toStoreError = (cause: unknown) => new TeamRequestStoreError({ cause });

export class TeamRequests extends Context.Service<
  TeamRequests,
  {
    readonly add: (request: NewTeamRequest) => Effect.Effect<string, TeamRequestStoreError>;
    readonly latest: (
      limit: number,
    ) => Effect.Effect<ReadonlyArray<TeamRequestRow>, TeamRequestStoreError>;
  }
>()("warmbuild/TeamRequests") {
  static readonly layer = Layer.effect(
    TeamRequests,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const findLatest = SqlSchema.findAll({
        Request: Schema.Number,
        Result: TeamRequestRow,
        execute: (limit) =>
          sql`SELECT * FROM team_requests ORDER BY created_at DESC LIMIT ${limit}`,
      });
      const insert = (id: string, request: NewTeamRequest) => sql`
        INSERT INTO team_requests
          (id, created_at, email, organization, size, note, page, user_agent)
        VALUES (${id}, ${Date.now()}, ${request.email}, ${request.organization},
          ${request.size}, ${request.note}, ${request.page}, ${request.userAgent})`;
      return {
        add: (request) => {
          const id = randomToken("trq_", 9);
          return insert(id, request).pipe(Effect.as(id), Effect.mapError(toStoreError));
        },
        latest: (limit) => findLatest(limit).pipe(Effect.mapError(toStoreError)),
      };
    }),
  );
}
