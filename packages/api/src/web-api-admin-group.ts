import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { Quotas, Tenant, TenantStatus } from "./web-api-account.ts";
import {
  AdminTenant,
  AuditEntry,
  InviteLink,
  InviteRedemption,
  NewInviteLink,
  SiteSettings,
  TeamRequest,
} from "./web-api-admin.ts";
import { UserAuth } from "./web-api-auth.ts";
import { Invalid, NotFound } from "./web-api-errors.ts";
import { Growth } from "./web-api-growth.ts";

export const TenantParams = { tenantId: Schema.String };

export class AdminGroup extends HttpApiGroup.make("admin")
  .add(
    HttpApiEndpoint.get("tenants", "/api/admin/tenants", { success: Schema.Array(AdminTenant) }),
    HttpApiEndpoint.post("setStatus", "/api/admin/tenants/:tenantId/status", {
      params: TenantParams,
      payload: Schema.Struct({ status: TenantStatus }),
      success: Tenant,
      error: [NotFound],
    }),
    HttpApiEndpoint.put("setQuotas", "/api/admin/tenants/:tenantId/quotas", {
      params: TenantParams,
      payload: Quotas,
      success: Tenant,
      error: [NotFound, Invalid],
    }),
    HttpApiEndpoint.get("audit", "/api/admin/audit", { success: Schema.Array(AuditEntry) }),
    HttpApiEndpoint.get("teamRequests", "/api/admin/team-requests", {
      success: Schema.Array(TeamRequest),
    }),
    HttpApiEndpoint.get("growth", "/api/admin/growth", {
      query: { days: Schema.optional(Schema.Literals(["7", "30", "90"])) },
      success: Growth,
    }),
    HttpApiEndpoint.get("settings", "/api/admin/settings", { success: SiteSettings }),
    HttpApiEndpoint.put("setSettings", "/api/admin/settings", {
      payload: SiteSettings,
      success: SiteSettings,
    }),
    HttpApiEndpoint.get("inviteLinks", "/api/admin/invite-links", {
      success: Schema.Array(InviteLink),
    }),
    HttpApiEndpoint.post("createInviteLink", "/api/admin/invite-links", {
      payload: NewInviteLink,
      success: InviteLink,
      error: [Invalid],
    }),
    HttpApiEndpoint.post("setInviteLinkActive", "/api/admin/invite-links/:linkId/active", {
      params: { linkId: Schema.String },
      payload: Schema.Struct({ active: Schema.Boolean }),
      success: InviteLink,
      error: [NotFound],
    }),
    HttpApiEndpoint.get("inviteLinkRedemptions", "/api/admin/invite-links/:linkId/redemptions", {
      params: { linkId: Schema.String },
      success: Schema.Array(InviteRedemption),
      error: [NotFound],
    }),
  )
  .middleware(UserAuth) {}
