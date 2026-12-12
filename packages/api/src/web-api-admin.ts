import { Schema } from "effect";
import { Tenant, TenantStatus } from "./web-api-account.ts";

export const AdminTenant = Schema.Struct({
  ...Tenant.fields,
  members: Schema.Number,
  creditCents: Schema.optional(Schema.Number),
});

export const InviteLinkStatus = Schema.Literals(["active", "expired", "exhausted", "disabled"]);

export const InviteLink = Schema.Struct({
  id: Schema.String,
  code: Schema.String,
  url: Schema.String,
  label: Schema.String,
  creditCents: Schema.Number,
  maxRedemptions: Schema.Number,
  redemptions: Schema.Number,
  createdBy: Schema.String,
  createdAt: Schema.Number,
  expiresAt: Schema.NullOr(Schema.Number),
  disabledAt: Schema.NullOr(Schema.Number),
  status: InviteLinkStatus,
});
export type InviteLink = typeof InviteLink.Type;

export const NewInviteLink = Schema.Struct({
  // Empty for a generated code; else 3–40 of a-z, 0-9 and -, starting with a letter or digit.
  code: Schema.String.check(Schema.isMaxLength(40)),
  label: Schema.String.check(Schema.isMaxLength(120)),
  creditCents: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000_000 })),
  maxRedemptions: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_000 })),
  expiresInDays: Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 730 }))),
});

export const InviteRedemption = Schema.Struct({
  tenantId: Schema.String,
  login: Schema.String,
  status: TenantStatus,
  userId: Schema.String,
  userLogin: Schema.NullOr(Schema.String),
  creditCents: Schema.Number,
  createdAt: Schema.Number,
});

export const RedeemedInviteLink = Schema.Struct({
  code: Schema.String,
  creditCents: Schema.Number,
  tenant: Tenant,
});

export const SiteSettings = Schema.Struct({
  autoApprove: Schema.Boolean,
});
export type SiteSettings = typeof SiteSettings.Type;

export const AuditEntry = Schema.Struct({
  id: Schema.Number,
  at: Schema.Number,
  adminId: Schema.String,
  adminLogin: Schema.NullOr(Schema.String),
  action: Schema.String,
  tenantId: Schema.NullOr(Schema.String),
  detail: Schema.String,
});

export const TeamRequest = Schema.Struct({
  id: Schema.String,
  createdAt: Schema.Number,
  email: Schema.String,
  organization: Schema.String,
  size: Schema.String,
  note: Schema.String,
  page: Schema.String,
  userAgent: Schema.String,
});
export type TeamRequest = typeof TeamRequest.Type;
