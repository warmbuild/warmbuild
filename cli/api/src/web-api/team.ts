import { Schema } from "effect";

export const Access = Schema.Literals(["admin", "member", "github", "invite", "former"]);

export const Developer = Schema.Struct({
  userId: Schema.String,
  login: Schema.String,
  avatarUrl: Schema.NullOr(Schema.String),
  access: Access,
  repositories: Schema.Array(Schema.String),
  accessUntil: Schema.NullOr(Schema.Number),
  tokens: Schema.Number,
  lastUsedAt: Schema.NullOr(Schema.Number),
  builds: Schema.Number,
  lastBuildAt: Schema.NullOr(Schema.Number),
  hits: Schema.Number,
  misses: Schema.Number,
  revoked: Schema.Boolean,
});
export type Developer = typeof Developer.Type;

export const Team = Schema.Struct({
  statsAvailable: Schema.Boolean,
  developers: Schema.Array(Developer),
});
export type Team = typeof Team.Type;

export const Invite = Schema.Struct({
  id: Schema.String,
  repository: Schema.String,
  note: Schema.String,
  createdBy: Schema.String,
  createdAt: Schema.Number,
  expiresAt: Schema.Number,
  uses: Schema.Number,
  revoked: Schema.Boolean,
});
export type Invite = typeof Invite.Type;

export const NewInvite = Schema.Struct({
  repository: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  note: Schema.String.check(Schema.isMaxLength(120)),
  expiresInDays: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 90 })),
});

export const CreatedInvite = Schema.Struct({ url: Schema.String, invite: Invite });

export const Redeemed = Schema.Struct({
  tenant: Schema.String,
  repository: Schema.String,
  expiresAt: Schema.Number,
  webUrl: Schema.String,
});

export const CliConfig = Schema.Struct({
  githubClientId: Schema.NullOr(Schema.String),
  cacheUrl: Schema.String,
  actionRef: Schema.String,
});

const MAX_CLI_REPOSITORIES = 50;
const MAX_REPOSITORY_NAME_LENGTH = 200;

export const CliLogin = Schema.Struct({
  githubToken: Schema.String,
  tenant: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  write: Schema.optional(Schema.Boolean),
  repositories: Schema.optional(
    Schema.Array(Schema.String.check(Schema.isMaxLength(MAX_REPOSITORY_NAME_LENGTH))).check(
      Schema.isMaxLength(MAX_CLI_REPOSITORIES),
    ),
  ),
});

export const CliToken = Schema.Struct({
  token: Schema.String,
  tenant: Schema.String,
  expiresAt: Schema.Number,
  repositories: Schema.optional(Schema.Array(Schema.String)),
});
