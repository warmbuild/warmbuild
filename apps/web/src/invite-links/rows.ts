import { Schema } from "effect";

export const LinkRow = Schema.Struct({
  id: Schema.String,
  code: Schema.String,
  label: Schema.String,
  credit_cents: Schema.Number,
  max_redemptions: Schema.Number,
  created_by: Schema.String,
  created_at: Schema.Number,
  expires_at: Schema.NullOr(Schema.Number),
  disabled_at: Schema.NullOr(Schema.Number),
  redemptions: Schema.Number,
});

export const RedemptionRow = Schema.Struct({
  tenant_id: Schema.String,
  login: Schema.String,
  status: Schema.Literals(["pending", "approved", "revoked"]),
  user_id: Schema.String,
  user_login: Schema.NullOr(Schema.String),
  credit_cents: Schema.Number,
  created_at: Schema.Number,
});

export const LedgerRow = Schema.Struct({
  id: Schema.Number,
  amount_cents: Schema.Number,
  reason: Schema.String,
  code: Schema.NullOr(Schema.String),
  note: Schema.String,
  created_at: Schema.Number,
  expires_at: Schema.NullOr(Schema.Number),
});
