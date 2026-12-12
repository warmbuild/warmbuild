import type { Me, Tenant } from "@warmbuild/api";
import { Effect } from "effect";
import {
  answer,
  DAY,
  empty,
  GB,
  LONG,
  NOW,
  scenario,
  type TenantParams,
} from "./preview-scenario.ts";

const LOGINS = [
  "acme-ios",
  "bluebird-labs",
  "cobalt",
  "driftwood-apps",
  "ember-studio",
  "fjord",
  "granite-health",
  "harbor",
  "iris-payments",
  "juniper",
  "kestrel-mobile",
  "lumen",
  "marlin",
  "nimbus-weather",
  "orchard",
  "pinecone",
  "quartz-ventures",
  "redwood-games",
  "saffron",
  "tidepool",
  "umber",
  "vantage-retail",
  "willow",
  "xenon",
  "yellowfin",
  "zephyr-travel",
  "alder",
  "basalt",
  "cedar-bank",
  "delta-fitness",
  "elm",
  "foxglove",
  LONG,
  "mikita",
];

const MISSING_TENANT_ID = "nope";

const status = (i: number): Tenant["status"] =>
  i % 7 === 3 ? "pending" : i % 11 === 5 ? "revoked" : i % 5 === 1 ? "pending" : "approved";

const tenantAt = (i: number, login: string): Tenant & { members: number } => {
  const quotas = {
    storageBytes: (i % 3 === 0 ? 50 : 20) * GB,
    egressBytes: (i % 4 === 0 ? 500 : 100) * GB,
    ops: (i % 2 ? 10 : 5) * 1e6,
  };
  const share = ((i * 37) % 100) / 100;
  const over = i === 6 ? "storage" : i === 17 ? "egress" : null;
  return {
    id: `t_${String(i + 1).padStart(3, "0")}`,
    login,
    accountType: login === "mikita" ? "User" : "Organization",
    status: status(i),
    regions: ["weur"],
    quotas,
    usage: {
      storageBytes:
        over === "storage" ? quotas.storageBytes * 1.02 : quotas.storageBytes * share * 0.9,
      egressBytes: over === "egress" ? quotas.egressBytes * 1.1 : quotas.egressBytes * share,
      ops: Math.round(quotas.ops * share * 0.6),
    },
    overQuota: over,
    usageSweptAt: NOW - 25 * 60_000,
    installed: i % 9 !== 4,
    createdAt: NOW - (LOGINS.length - i) * 4.3 * DAY,
    members: 1 + ((i * 13) % 48),
  };
};

export let adminTenants = empty ? [] : LOGINS.map((login, i) => tenantAt(i, login));

const mine = (): Me["tenants"] => {
  if (empty) return [];
  if (scenario === "member")
    return [
      {
        id: "t_002",
        login: "bluebird-labs",
        accountType: "Organization",
        status: "approved",
        role: "member",
      },
    ];
  if (scenario === "pending")
    return [
      {
        id: "t_new",
        login: "kestrel-mobile",
        accountType: "Organization",
        status: "pending",
        role: "admin",
      },
    ];
  return [
    { id: "t_034", login: "mikita", accountType: "User", status: "approved", role: "admin" },
    {
      id: "t_001",
      login: "acme-ios",
      accountType: "Organization",
      status: "approved",
      role: "admin",
    },
    { id: "t_033", login: LONG, accountType: "Organization", status: "pending", role: "member" },
  ];
};

export const me: Me = {
  user: { id: "1", login: scenario === "member" ? "jordan-lee" : "mikitahimpel", avatarUrl: null },
  isAdmin:
    scenario === "admin" || scenario === "empty" || scenario === "error" || scenario === "loading",
  tenants: mine(),
  installUrl: "https://github.com/apps/warmbuild-dev/installations/new",
  cacheUrl: "https://cache-dev.example",
  actionRef: "warmbuild/action@v1",
};

export const tenant = (id: string): Tenant => {
  if (id === "t_new") {
    return {
      ...tenantAt(10, "kestrel-mobile"),
      id,
      status: "pending",
      installed: false,
      overQuota: "storage",
      usage: { storageBytes: 20.4 * GB, egressBytes: 12 * GB, ops: 400_000 },
      quotas: { storageBytes: 20 * GB, egressBytes: 100 * GB, ops: 5e6 },
    };
  }
  const found = adminTenants.find((t) => t.id === id) ?? tenantAt(1, "bluebird-labs");
  const { members: _, ...withoutMembers } = found;
  return {
    ...withoutMembers,
    usageSweptAt: id === "t_033" ? null : withoutMembers.usageSweptAt,
  };
};

const audit = empty
  ? []
  : Array.from({ length: 18 }, (_, i) => ({
      id: 100 - i,
      at: NOW - i * 7 * 3600_000,
      adminId: "35845120",
      adminLogin: "mikitahimpel",
      action: ["tenant.approve", "tenant.quotas", "tenant.revoke"][i % 3]!,
      tenantId: adminTenants[(i * 5) % adminTenants.length]?.id ?? null,
      detail:
        i % 3 === 1
          ? `{"storageBytes":50000000000,"egressBytes":500000000000,"ops":10000000,"previous":{"storageBytes":20000000000}}`
          : `status → ${["approved", "", "revoked"][i % 3]}`,
    }));

export const accountTenantRoutes = {
  me: () => Effect.succeed(me).pipe(Effect.delay(200)),
  tenant: ({ params }: TenantParams) =>
    params.tenantId === MISSING_TENANT_ID
      ? Effect.fail({ _tag: "NotFound", message: "no such tenant" }).pipe(Effect.delay(350))
      : answer(() => tenant(params.tenantId)),
};

export const adminTenantRoutes = {
  tenants: () => answer(() => adminTenants),
  audit: () => answer(() => audit),
  setStatus: ({ params, payload }: TenantParams & { payload: { status: Tenant["status"] } }) =>
    answer(() => {
      adminTenants = adminTenants.map((t) =>
        t.id === params.tenantId ? { ...t, status: payload.status } : t,
      );
      return tenant(params.tenantId);
    }),
  setQuotas: ({ params, payload }: TenantParams & { payload: Tenant["quotas"] }) =>
    answer(() => {
      adminTenants = adminTenants.map((t) =>
        t.id === params.tenantId ? { ...t, quotas: payload } : t,
      );
      return tenant(params.tenantId);
    }),
};
