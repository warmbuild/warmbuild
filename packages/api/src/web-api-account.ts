import { Schema } from "effect";

export const TenantStatus = Schema.Literals(["pending", "approved", "revoked"]);
export const Role = Schema.Literals(["admin", "member"]);

export const User = Schema.Struct({
  id: Schema.String,
  login: Schema.String,
  avatarUrl: Schema.NullOr(Schema.String),
});

export const TenantSummary = Schema.Struct({
  id: Schema.String,
  login: Schema.String,
  accountType: Schema.String,
  status: TenantStatus,
  role: Role,
});
export type TenantSummary = typeof TenantSummary.Type;

export const Me = Schema.Struct({
  user: User,
  isAdmin: Schema.Boolean,
  tenants: Schema.Array(TenantSummary),
  installUrl: Schema.NullOr(Schema.String),
  cacheUrl: Schema.String,
  actionRef: Schema.String,
  invite: Schema.optional(
    Schema.NullOr(Schema.Struct({ code: Schema.String, creditCents: Schema.Number })),
  ),
});
export type Me = typeof Me.Type;

export const Quotas = Schema.Struct({
  storageBytes: Schema.Number,
  egressBytes: Schema.Number,
  ops: Schema.Number,
});
export type Quotas = typeof Quotas.Type;

export const Tenant = Schema.Struct({
  id: Schema.String,
  login: Schema.String,
  accountType: Schema.String,
  status: TenantStatus,
  regions: Schema.Array(Schema.String),
  quotas: Quotas,
  usage: Quotas,
  overQuota: Schema.NullOr(Schema.String),
  usageSweptAt: Schema.NullOr(Schema.Number),
  installed: Schema.Boolean,
  createdAt: Schema.Number,
  inviteCode: Schema.optional(Schema.NullOr(Schema.String)),
});
export type Tenant = typeof Tenant.Type;

export const ApiToken = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  canWrite: Schema.Boolean,
  createdBy: Schema.String,
  createdAt: Schema.Number,
  expiresAt: Schema.NullOr(Schema.Number),
  lastUsedAt: Schema.NullOr(Schema.Number),
});
export type ApiToken = typeof ApiToken.Type;

export const NewToken = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80)),
  canWrite: Schema.Boolean,
  expiresInDays: Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 366 }))),
});

export const CreatedToken = Schema.Struct({ token: Schema.String, apiToken: ApiToken });

export const WriteRule = Schema.Struct({
  repository: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  ref: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
});
export type WriteRule = typeof WriteRule.Type;

export const WriteRules = Schema.Struct({
  // Empty means the default: every repository's default branch.
  rules: Schema.Array(WriteRule).check(Schema.isMaxLength(100)),
});

export const CreditEntry = Schema.Struct({
  id: Schema.Number,
  amountCents: Schema.Number,
  reason: Schema.String,
  inviteCode: Schema.NullOr(Schema.String),
  note: Schema.String,
  createdAt: Schema.Number,
  expiresAt: Schema.NullOr(Schema.Number),
});

export const Credits = Schema.Struct({
  balanceCents: Schema.Number,
  entries: Schema.Array(CreditEntry),
});
export type Credits = typeof Credits.Type;
