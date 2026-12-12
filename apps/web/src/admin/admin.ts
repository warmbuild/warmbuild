import { Invalid, NotFound, type Quotas, type TenantStatus, WebApi } from "@warmbuild/api";
import { markMilestone } from "@warmbuild/backend/events";
import { Effect, Option } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { SqlClient } from "effect/sql";
import { adminInviteLinkHandlers } from "./invite-links-api.ts";
import { requireAdmin, storeDown } from "../api-access.ts";
import { WebEnv } from "../env.ts";
import { growth, GrowthSource } from "../growth.ts";
import { InviteLinks } from "../invite-links/invite-links.ts";
import { Store, tenantView } from "../store/store.ts";
import { TeamRequests, teamRequestView } from "../team-requests/team-requests.ts";

const GiB = 1024 ** 3;
const MAX_QUOTA = 1e6 * GiB;
const DEFAULT_GROWTH_DAYS = "30";
const TEAM_REQUESTS_SHOWN = 50;
const AUDIT_ENTRIES = 200;

interface TenantParams {
  readonly params: { readonly tenantId: string };
}

const invalidQuota = (value: number) => !Number.isFinite(value) || value < 0 || value > MAX_QUOTA;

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
    const env = yield* WebEnv;
    const links = yield* InviteLinks;
    const sql = yield* SqlClient.SqlClient;
    const growthSource = yield* GrowthSource;
    const teamRequests = yield* TeamRequests;
    const inviteLinks = adminInviteLinkHandlers(env, store, links);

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

    const setStatus = ({
      params,
      payload,
    }: TenantParams & { readonly payload: { readonly status: typeof TenantStatus.Type } }) =>
      Effect.gen(function* () {
        const admin = yield* requireAdmin;
        const tenant = yield* store
          .setStatus(params.tenantId, payload.status)
          .pipe(Effect.catch(storeDown));
        if (Option.isNone(tenant)) return yield* new NotFound({ message: "no such tenant" });
        yield* store
          .audit({
            adminId: admin.userId,
            action: `status:${payload.status}`,
            tenantId: params.tenantId,
            detail: { login: tenant.value.login },
          })
          .pipe(Effect.catch(storeDown));
        if (payload.status === "approved")
          yield* Effect.promise(() =>
            markMilestone(env.DB, env.EVENTS, params.tenantId, "approved", "admin").catch(
              () => false,
            ),
          );
        return tenantView(tenant.value);
      });

    const setQuotas = ({ params, payload }: TenantParams & { readonly payload: Quotas }) =>
      Effect.gen(function* () {
        const admin = yield* requireAdmin;
        const values = [payload.storageBytes, payload.egressBytes, payload.ops];
        if (values.some(invalidQuota))
          return yield* new Invalid({ message: "quotas must be between 0 and 1 PiB" });
        const tenant = yield* store
          .setQuotas(params.tenantId, payload)
          .pipe(Effect.catch(storeDown));
        if (Option.isNone(tenant)) return yield* new NotFound({ message: "no such tenant" });
        yield* store
          .audit({
            adminId: admin.userId,
            action: "set-quotas",
            tenantId: params.tenantId,
            detail: payload,
          })
          .pipe(Effect.catch(storeDown));
        return tenantView(tenant.value);
      });

    return handlers
      .handle("growth", growthOf)
      .handle("settings", () =>
        requireAdmin.pipe(
          Effect.andThen(store.autoApprove.pipe(Effect.catch(storeDown))),
          Effect.map((autoApprove) => ({ autoApprove })),
        ),
      )
      .handle("setSettings", setSettings)
      .handle("inviteLinks", inviteLinks.list)
      .handle("createInviteLink", inviteLinks.create)
      .handle("setInviteLinkActive", inviteLinks.setActive)
      .handle("inviteLinkRedemptions", inviteLinks.redemptions)
      .handle("tenants", () =>
        requireAdmin.pipe(Effect.andThen(store.allTenants.pipe(Effect.catch(storeDown)))),
      )
      .handle("setStatus", setStatus)
      .handle("setQuotas", setQuotas)
      .handle("teamRequests", () =>
        requireAdmin.pipe(
          Effect.andThen(teamRequests.latest(TEAM_REQUESTS_SHOWN).pipe(Effect.catch(storeDown))),
          Effect.map((rows) => rows.map(teamRequestView)),
        ),
      )
      .handle("audit", () =>
        requireAdmin.pipe(
          Effect.andThen(store.auditLog(AUDIT_ENTRIES).pipe(Effect.catch(storeDown))),
          Effect.map((rows) => rows.map(auditEntryView)),
        ),
      );
  }),
);
