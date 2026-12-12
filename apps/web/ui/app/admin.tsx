import type { Tenant } from "@warmbuild/api";
import { useState } from "react";
import {
  Badge,
  MiniMeter,
  SkeletonTable,
  Stat,
  Stats,
  type Tone,
  Button,
  Card,
  Dialog,
  EmptyState,
  Input,
  PageHeader,
  Stack,
  Table,
  TabLinks,
  TabPanel,
  Tabs,
  TenantStatus,
  Text,
  Truncate,
  TwoLine,
  useConfirm,
  useToast,
} from "../primitives/index.ts";
import { call } from "./api.ts";
import { bytes, count, dateTime } from "./format.ts";
import { Problem, useLoad } from "./hooks.tsx";
import { Growth } from "./growth.tsx";
import { AutoApprove, InviteLinks } from "./invites.tsx";

type AdminTenant = Tenant & { readonly members: number; readonly creditCents?: number | undefined };
const GB = 1e9;
const ORDER: Record<string, number> = { pending: 0, approved: 1, revoked: 2 };

export function Admin({ tab }: { readonly tab: string }) {
  return (
    <Stack gap={6}>
      <div>
        <PageHeader
          title="Admin"
          description="Approve the accounts that installed the GitHub App, set their quotas, hand out invite links, and see who changed what."
        />
        <TabLinks
          label="Admin sections"
          current={tab}
          items={[
            { id: "tenants", label: "Accounts", href: "#/admin/tenants" },
            { id: "growth", label: "Growth", href: "#/admin/growth" },
            { id: "invites", label: "Invite links", href: "#/admin/invites" },
            { id: "audit", label: "Audit log", href: "#/admin/audit" },
          ]}
        />
      </div>
      {tab === "audit" ? (
        <Audit />
      ) : tab === "invites" ? (
        <InviteLinks />
      ) : tab === "growth" ? (
        <Growth />
      ) : (
        <AdminTenants />
      )}
    </Stack>
  );
}

function AdminTenants() {
  const tenants = useLoad(() => call((c) => c.admin.tenants()), []);
  const [filter, setFilter] = useState("all");
  const [editing, setEditing] = useState<AdminTenant>();
  const { dialog, confirm } = useConfirm();
  const toast = useToast();
  if (tenants.error) return <Problem error={tenants.error} onRetry={tenants.reload} />;
  if (!tenants.data) return <SkeletonTable rows={6} label="Loading accounts" />;
  const all = [...tenants.data].sort(
    (a, b) => (ORDER[a.status] ?? 3) - (ORDER[b.status] ?? 3) || a.login.localeCompare(b.login),
  );
  const by = (s: string) => all.filter((t) => t.status === s);
  const rows = filter === "all" ? all : by(filter);

  const setStatus = async (t: AdminTenant, status: "approved" | "revoked") => {
    const ok = await confirm(
      status === "approved"
        ? {
            title: `Approve ${t.login}?`,
            description: `Builds in ${t.login}’s repositories start using the cache on their next run.`,
            confirmLabel: "Approve",
          }
        : {
            title: `Revoke ${t.login}?`,
            description: "Its builds continue without the cache. You can approve it again later.",
            confirmLabel: "Revoke access",
            danger: true,
          },
    );
    if (!ok) return;
    try {
      await call((c) => c.admin.setStatus({ params: { tenantId: t.id }, payload: { status } }));
      toast(`${t.login} ${status === "approved" ? "approved" : "revoked"}.`, "success");
      tenants.reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    }
  };

  const overQuota = all.filter((t) => t.overQuota).length;
  const notInstalled = all.filter((t) => !t.installed).length;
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
      {all.length > 0 && (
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
          <Stat
            label="App not installed"
            value={count(notInstalled)}
            sub="uninstalled from GitHub"
          />
        </Stats>
      )}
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
            <EmptyState
              icon="users"
              level={2}
              title={filter === "all" ? "No accounts yet" : `No ${filter} accounts`}
              description={
                filter === "all"
                  ? "Accounts appear here when someone installs the GitHub App."
                  : filter === "pending"
                    ? "Every account that installed the app has been reviewed."
                    : undefined
              }
            />
          ) : (
            <Table
              caption="Accounts"
              stackOnMobile
              rows={rows}
              rowKey={(t) => t.id}
              columns={[
                {
                  key: "account",
                  header: "Account",
                  truncate: true,
                  cell: (t) => (
                    <TwoLine
                      top={
                        <a className="link" href={`#/t/${t.id}`} title={t.login}>
                          {t.login}
                        </a>
                      }
                      bottom={
                        <>
                          {t.accountType === "User" ? "Personal account" : t.accountType}
                          {t.inviteCode && <> · via /r/{t.inviteCode}</>}
                          {!t.installed && (
                            <>
                              {" "}
                              ·{" "}
                              <span className="tbl-sub" data-tone="warning">
                                app not installed
                              </span>
                            </>
                          )}
                          {t.overQuota && (
                            <>
                              {" "}
                              ·{" "}
                              <span className="tbl-sub" data-tone="error">
                                over {t.overQuota} quota
                              </span>
                            </>
                          )}
                        </>
                      }
                    />
                  ),
                },
                {
                  key: "status",
                  header: "Status",
                  shrink: true,
                  cell: (t) => <TenantStatus status={t.status} />,
                },
                {
                  key: "members",
                  header: "Members",
                  numeric: true,
                  hideOnMobile: true,
                  cell: (t) => count(t.members),
                },
                {
                  key: "egress",
                  header: "Downloads this month",
                  align: "right",
                  shrink: true,
                  cell: (t) => (
                    <MiniMeter
                      label={`Downloads for ${t.login}`}
                      value={t.usage.egressBytes}
                      max={t.quotas.egressBytes}
                      format={bytes}
                    />
                  ),
                },
                {
                  key: "since",
                  header: "Since",
                  numeric: true,
                  hideOnMobile: true,
                  cell: (t) => (
                    <span title={new Date(t.createdAt).toLocaleString()}>{since(t.createdAt)}</span>
                  ),
                },
                {
                  key: "actions",
                  header: <span className="sr-only">Actions</span>,
                  shrink: true,
                  align: "right",
                  cell: (t) => (
                    <Stack direction="row" gap={2} justify="end">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setEditing(t)}
                        aria-label={`Edit quotas for ${t.login}`}
                      >
                        Quotas
                      </Button>
                      {t.status === "approved" ? (
                        <Button
                          size="sm"
                          variant="danger"
                          wide
                          onClick={() => void setStatus(t, "revoked")}
                          aria-label={`Revoke ${t.login}`}
                        >
                          Revoke
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          variant={t.status === "pending" ? "primary" : "secondary"}
                          wide
                          onClick={() => void setStatus(t, "approved")}
                          aria-label={`Approve ${t.login}`}
                        >
                          Approve
                        </Button>
                      )}
                    </Stack>
                  ),
                },
              ]}
            />
          )}
        </TabPanel>
      </Card>
    </Stack>
  );
}

// "Mar 4" this year, "Mar 4, 2025" before.
const since = (ms: number) =>
  new Date(ms).toLocaleDateString(
    undefined,
    new Date(ms).getFullYear() === new Date().getFullYear()
      ? { month: "short", day: "numeric" }
      : { year: "numeric", month: "short", day: "numeric" },
  );

function QuotaDialog({
  tenant,
  onClose,
  onSaved,
}: {
  readonly tenant: AdminTenant;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}) {
  const [storage, setStorage] = useState(String(tenant.quotas.storageBytes / GB));
  const [egress, setEgress] = useState(String(tenant.quotas.egressBytes / GB));
  const [ops, setOps] = useState(String(tenant.quotas.ops / 1e6));
  const [error, setError] = useState<string>();
  const save = async () => {
    try {
      await call((c) =>
        c.admin.setQuotas({
          params: { tenantId: tenant.id },
          payload: {
            storageBytes: Number(storage) * GB,
            egressBytes: Number(egress) * GB,
            ops: Math.round(Number(ops) * 1e6),
          },
        }),
      );
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      onSubmit={save}
      title={`Quotas for ${tenant.login}`}
      description="Limits apply from the next usage sweep."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary">
            Save quotas
          </Button>
        </>
      }
    >
      <Stack gap={3}>
        <Input
          label="Storage, GB"
          inputMode="decimal"
          value={storage}
          onChange={(e) => setStorage(e.target.value)}
          hint={`Using ${bytes(tenant.usage.storageBytes)}`}
        />
        <Input
          label="Downloads per month, GB"
          inputMode="decimal"
          value={egress}
          onChange={(e) => setEgress(e.target.value)}
          hint={`Using ${bytes(tenant.usage.egressBytes)}`}
        />
        <Input
          label="Operations per month, millions"
          inputMode="decimal"
          value={ops}
          onChange={(e) => setOps(e.target.value)}
          hint={`Using ${count(tenant.usage.ops)}`}
        />
        {error && (
          <Text tone="error" size="sm">
            {error}
          </Text>
        )}
      </Stack>
    </Dialog>
  );
}

const ACTION_TONE: Record<string, Tone> = { "tenant.approve": "success", "tenant.revoke": "error" };

function Audit() {
  const audit = useLoad(() => call((c) => c.admin.audit()), []);
  // Only to show account names instead of ids; the log still renders without it.
  const tenants = useLoad(() => call((c) => c.admin.tenants()), []);
  const names = new Map((tenants.data ?? []).map((t) => [t.id, t.login]));
  if (audit.error) return <Problem error={audit.error} onRetry={audit.reload} />;
  if (!audit.data) return <SkeletonTable rows={5} label="Loading the audit log" />;
  if (audit.data.length === 0)
    return (
      <EmptyState
        icon="inbox"
        level={2}
        title="Nothing in the log yet"
        description="Approvals, revocations and quota changes appear here."
      />
    );
  return (
    <Card flush>
      <Table
        caption="Audit log"
        stackOnMobile
        rows={audit.data}
        rowKey={(e) => e.id}
        columns={[
          {
            key: "at",
            header: "When",
            shrink: true,
            cell: (e) => (
              <Text as="span" size="sm" tone="muted" num>
                {dateTime(e.at)}
              </Text>
            ),
          },
          {
            key: "action",
            header: "Action",
            shrink: true,
            cell: (e) => (
              <Badge mono tone={ACTION_TONE[e.action]}>
                {e.action}
              </Badge>
            ),
          },
          {
            key: "tenant",
            header: "Account",
            shrink: true,
            cell: (e) =>
              e.tenantId ? (
                <a className="link" href={`#/t/${e.tenantId}`}>
                  {names.get(e.tenantId) ?? e.tenantId}
                </a>
              ) : (
                <Text as="span" tone="subtle">
                  –
                </Text>
              ),
          },
          {
            key: "who",
            header: "By",
            shrink: true,
            hideOnMobile: true,
            cell: (e) => (
              <Text as="span" size="sm" tone="muted">
                {e.adminLogin ?? e.adminId}
              </Text>
            ),
          },
          {
            key: "detail",
            header: "Detail",
            truncate: true,
            hideOnMobile: true,
            cell: (e) => <Truncate text={e.detail} mono />,
          },
        ]}
      />
    </Card>
  );
}
