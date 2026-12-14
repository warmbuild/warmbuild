import { WebApi } from "@warmbuild/api";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { SqlClient } from "effect/sql";
import { adminInviteLinkHandlers } from "./invite-links-api.ts";
import { adminTenantHandlers } from "./tenant-admin-api.ts";
import { requireAdmin, storeDown } from "../api-access.ts";
import { WebConfig } from "../config.ts";
import { growth, GrowthSource } from "../growth.ts";
import { InviteLinks } from "../invite-links/invite-links.ts";
import { ProductEvents } from "../product-events.ts";
import { Store } from "../store/store.ts";
import { TeamRequests, teamRequestView } from "../team-requests/team-requests.ts";

const DEFAULT_GROWTH_DAYS = "30";
const TEAM_REQUESTS_SHOWN = 50;
const AUDIT_ENTRIES = 200;

const auditEntryView = (row: Effect.Success<ReturnType<Store["Service"]["auditLog"]>>[number]) => ({
  id: row.id,
  at: row.at,
  adminId: row.admin_id,
  adminLogin: row.admin_login,
  action: row.action,
  tenantId: row.tenant_id,
  detail: row.detail,
});

export const AdminLive = HttpApiBuilder.group(
  WebApi,
  "admin",
  Effect.fn(function* (handlers) {
    const store = yield* Store;
    const config = yield* WebConfig;
    const events = yield* ProductEvents;
    const links = yield* InviteLinks;
    const sql = yield* SqlClient.SqlClient;
    const growthSource = yield* GrowthSource;
    const teamRequests = yield* TeamRequests;
    const inviteLinks = adminInviteLinkHandlers(config.publicUrl, store, links);
    const tenants = adminTenantHandlers(store, events);

    const growthOf = ({ query }: { readonly query: { readonly days?: string | undefined } }) =>
      Effect.gen(function* () {
        yield* requireAdmin;
        const all = yield* links.list.pipe(Effect.catch(storeDown));
        return yield* growth(Number(query.days ?? DEFAULT_GROWTH_DAYS), all).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.provideService(GrowthSource, growthSource),
          Effect.catch(storeDown),
        );
      });

    const setSettings = ({ payload }: { readonly payload: { readonly autoApprove: boolean } }) =>
      Effect.gen(function* () {
        const admin = yield* requireAdmin;
        yield* store
          .setAutoApprove(payload.autoApprove, admin.userId)
          .pipe(Effect.catch(storeDown));
        yield* store
          .audit({ adminId: admin.userId, action: "settings", tenantId: null, detail: payload })
          .pipe(Effect.catch(storeDown));
        return { autoApprove: payload.autoApprove };
      });

    const settings = () =>
      Effect.gen(function* () {
        yield* requireAdmin;
        const autoApprove = yield* store.autoApprove.pipe(Effect.catch(storeDown));
        return { autoApprove };
      });

    const latestTeamRequests = () =>
      Effect.gen(function* () {
        yield* requireAdmin;
        const rows = yield* teamRequests.latest(TEAM_REQUESTS_SHOWN).pipe(Effect.catch(storeDown));
        return rows.map(teamRequestView);
      });

    const auditLog = () =>
      Effect.gen(function* () {
        yield* requireAdmin;
        const rows = yield* store.auditLog(AUDIT_ENTRIES).pipe(Effect.catch(storeDown));
        return rows.map(auditEntryView);
      });

    return handlers
      .handle("growth", growthOf)
      .handle("settings", settings)
      .handle("setSettings", setSettings)
      .handle("inviteLinks", inviteLinks.list)
      .handle("createInviteLink", inviteLinks.create)
      .handle("setInviteLinkActive", inviteLinks.setActive)
      .handle("inviteLinkRedemptions", inviteLinks.redemptions)
      .handle("tenants", tenants.list)
      .handle("setStatus", tenants.setStatus)
      .handle("setQuotas", tenants.setQuotas)
      .handle("teamRequests", latestTeamRequests)
      .handle("audit", auditLog);
  }),
);
