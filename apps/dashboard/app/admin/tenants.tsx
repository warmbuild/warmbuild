import type { Tenant } from "@warmbuild/api";
import { useState } from "react";
import {
  Card,
  EmptyState,
  SkeletonCard,
  SkeletonStats,
  SkeletonTable,
  Stack,
  Stat,
  Stats,
  TabPanel,
  Tabs,
  useConfirm,
  useToast,
} from "@warmbuild/ui";
import { AdminTenantTable } from "./tenant-table.tsx";
import { call } from "../api.ts";
import { loaders } from "../first-screen.ts";
import { count } from "../format.ts";
import { Problem, useLoad } from "../hooks.tsx";
import { AutoApprove } from "../invites/invites.tsx";
import { QuotaDialog } from "./quota-dialog.tsx";

export type AdminTenant = Tenant & {
  readonly members: number;
  readonly creditCents?: number | undefined;
};
export type TenantDecision = "approved" | "revoked";

const ORDER: Record<string, number> = { pending: 0, approved: 1, revoked: 2 };
const UNKNOWN_STATUS_ORDER = 3;

const statusOrder = (tenant: AdminTenant) => ORDER[tenant.status] ?? UNKNOWN_STATUS_ORDER;

const decisionPrompt = (tenant: AdminTenant, status: TenantDecision) =>
  status === "approved"
    ? {
        title: `Approve ${tenant.login}?`,
        description: `Builds in ${tenant.login}’s repositories start using the cache on their next run.`,
        confirmLabel: "Approve",
      }
    : {
        title: `Revoke ${tenant.login}?`,
        description: "Its builds continue without the cache. You can approve it again later.",
        confirmLabel: "Revoke access",
        danger: true,
      };

export function AdminTenants() {
  const tenants = useLoad(loaders.tenants, [], "tenants");
  const [filter, setFilter] = useState("all");
  const [editing, setEditing] = useState<AdminTenant>();
  const { dialog, confirm } = useConfirm();
  const toast = useToast();
  if (tenants.error) return <Problem error={tenants.error} onRetry={tenants.reload} />;
  if (!tenants.data) return <TenantsSkeleton />;
  const all = [...tenants.data].sort(
    (a, b) => statusOrder(a) - statusOrder(b) || a.login.localeCompare(b.login),
  );
  const by = (s: string) => all.filter((t) => t.status === s);
  const rows = filter === "all" ? all : by(filter);

  const setStatus = async (t: AdminTenant, status: TenantDecision) => {
    const ok = await confirm(decisionPrompt(t, status));
    if (!ok) return;
    try {
      await call((c) => c.admin.setStatus({ params: { tenantId: t.id }, payload: { status } }));
      toast(`${t.login} ${status === "approved" ? "approved" : "revoked"}.`, "success");
      tenants.reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    }
  };

  return (
    <Stack gap={6}>
      {dialog}
      <AutoApprove />
      {editing && (
        <QuotaDialog
          tenant={editing}
          onClose={() => setEditing(undefined)}
          onSaved={() => {
            setEditing(undefined);
            toast(`Quotas for ${editing.login} saved.`, "success");
            tenants.reload();
          }}
        />
      )}
      {all.length > 0 && <TenantStats all={all} />}
      <Card flush>
        <Tabs
          label="Filter accounts by status"
          idBase="accounts"
          inset
          value={filter}
          onChange={setFilter}
          items={[
            { id: "all", label: "All", count: all.length },
            { id: "pending", label: "Pending", count: by("pending").length },
            { id: "approved", label: "Approved", count: by("approved").length },
            { id: "revoked", label: "Revoked", count: by("revoked").length },
          ]}
        />
        <TabPanel idBase="accounts" id={filter}>
          {rows.length === 0 ? (
            <NoTenants filter={filter} />
          ) : (
            <AdminTenantTable
              rows={rows}
              onEditQuotas={setEditing}
              onSetStatus={(t, status) => void setStatus(t, status)}
            />
          )}
        </TabPanel>
      </Card>
    </Stack>
  );
}

const SKELETON_ROWS = 6;
const CHECKBOX_ROW_HEIGHT = 36;

export function TenantsSkeleton() {
  return (
    <Stack gap={6}>
      <SkeletonCard rows={1} rowHeight={CHECKBOX_ROW_HEIGHT} label="Loading new-account settings" />
      <SkeletonStats label="Loading accounts" />
      <SkeletonTable tabs rows={SKELETON_ROWS} label="Loading accounts" />
    </Stack>
  );
}

function TenantStats({ all }: { readonly all: ReadonlyArray<AdminTenant> }) {
  const by = (s: string) => all.filter((t) => t.status === s);
  const overQuota = all.filter((t) => t.overQuota).length;
  const notInstalled = all.filter((t) => !t.installed).length;
  return (
    <Stats label="Accounts at a glance">
      <Stat
        label="Accounts"
        value={count(all.length)}
        sub={`${count(by("approved").length)} approved`}
      />
      <Stat
        label="Waiting for approval"
        value={count(by("pending").length)}
        tone={by("pending").length > 0 ? "warning" : undefined}
        sub={by("pending").length > 0 ? "listed first" : "none waiting"}
      />
      <Stat
        label="Over a quota"
        value={count(overQuota)}
        tone={overQuota > 0 ? "error" : undefined}
        sub="storage or downloads"
      />
      <Stat label="App not installed" value={count(notInstalled)} sub="uninstalled from GitHub" />
    </Stats>
  );
}

const EMPTY_DESCRIPTIONS: Record<string, string> = {
  all: "Accounts appear here when someone installs the GitHub App.",
  pending: "Every account that installed the app has been reviewed.",
  revoked: "An account you revoke is listed here and can be approved again.",
};

function NoTenants({ filter }: { readonly filter: string }) {
  return (
    <EmptyState
      compact
      icon="users"
      level={2}
      title={filter === "all" ? "No accounts yet" : `No ${filter} accounts`}
      description={EMPTY_DESCRIPTIONS[filter]}
    />
  );
}
