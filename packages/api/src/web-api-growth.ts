import { Schema } from "effect";
import { InviteLinkStatus } from "./web-api-admin.ts";

const Count = Schema.Number;

const Funnel = Schema.Struct({
  visits: Count,
  installScripts: Count,
  signIns: Count,
  installs: Count,
  approved: Count,
  ciSessions: Count,
  activated: Count,
  warmPullRequests: Count,
});

const GrowthDay = Schema.Struct({
  day: Schema.String,
  visits: Count,
  installScripts: Count,
  signIns: Count,
  installs: Count,
  activated: Count,
});

const Campaign = Schema.Struct({
  source: Schema.String,
  medium: Schema.String,
  campaign: Schema.String,
  visits: Count,
});

const InviteLinkGrowth = Schema.Struct({
  code: Schema.String,
  label: Schema.String,
  status: InviteLinkStatus,
  visits: Count,
  redemptions: Count,
  totalRedemptions: Count,
  maxRedemptions: Count,
});

const Cohort = Schema.Struct({ cohort: Count, retained: Count });

export const Growth = Schema.Struct({
  days: Schema.Number,
  eventsAvailable: Schema.Boolean,
  usageAvailable: Schema.Boolean,
  funnel: Funnel,
  events: Schema.Record(Schema.String, Count),
  daily: Schema.Array(GrowthDay),
  referrers: Schema.Array(Schema.Struct({ host: Schema.String, visits: Count })),
  campaigns: Schema.Array(Campaign),
  invites: Schema.Array(InviteLinkGrowth),
  weeklyActive: Schema.Array(Schema.Struct({ week: Schema.String, tenants: Count })),
  retention: Schema.Struct({ week2: Cohort, week4: Cohort }),
  warmRepositories: Schema.NullOr(Count),
});
export type Growth = typeof Growth.Type;
