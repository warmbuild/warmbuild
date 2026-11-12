import type { Tenant } from "@warmbuild/api";
import { useState } from "react";
import {
  Badge,
  Button,
  Card,
  Dialog,
  EmptyState,
  Input,
  PageHeader,
  SkeletonCard,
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

type AdminTenant = Tenant & { readonly members: number };
const GB = 1e9;
const ORDER: Record<string, number> = { pending: 0, approved: 1, revoked: 2 };

export function Admin({ tab }: { readonly tab: string }) {
  return (
    <Stack gap={6}>
      <div>
        <PageHeader title="Admin" />
        <TabLinks
          label="Admin sections"
          current={tab}
          items={[
            { id: "tenants", label: "Accounts", href: "#/admin/tenants" },
            { id: "audit", label: "Audit log", href: "#/admin/audit" },
          ]}
        />
      </div>
      {tab === "audit" ? <Audit /> : <AdminTenants />}
    </Stack>
  );
}

function AdminTenants() {
  const tenants = useLoad(() => call((c) => c.admin.tenants()), []);
  const [filter, setFilter] = useState("all");
  const [editing, setEditing] = useState<AdminTenant>();
  const { dialog, confirm } = useConfirm();
  const toast = useToast();
  if (tenants.error) return <Problem error={tenants.error} />;
  if (!tenants.data) return <SkeletonCard rows={5} label="Loading accounts" />;
  const all = [...tenants.data].sort((a, b) => (ORDER[a.status] ?? 3) - (ORDER[b.status] ?? 3) || a.login.localeCompare(b.login));
  const by = (s: string) => all.filter((t) => t.status === s);
  const rows = filter === "all" ? all : by(filter);

  const setStatus = async (t: AdminTenant, status: "approved" | "revoked") => {
    const ok = await confirm(
      status === "approved"
        ? { title: `Approve ${t.login}?`, description: `Builds in ${t.login}’s repositories start using the cache on their next run.`, confirmLabel: "Approve" }
        : { title: `Revoke ${t.login}?`, description: "Its builds continue without the cache. You can approve it again later.", confirmLabel: "Revoke access", danger: true },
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

  return (
    <>
      {dialog}
      {editing && <QuotaDialog tenant={editing} onClose={() => setEditing(undefined)} onSaved={() => { setEditing(undefined); toast(`Quotas for ${editing.login} saved.`, "success"); tenants.reload(); }} />}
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
            <EmptyState title={filter === "all" ? "No accounts yet" : `No ${filter} accounts`} description={filter === "all" ? "Accounts appear when someone installs the GitHub App." : undefined} />
          ) : (
            <Table
              caption="Accounts"
              rows={rows}
              rowKey={(t) => t.id}
              columns={[
                {
                  key: "account",
                  header: "Account",
                  truncate: true,
                  cell: (t) => (
                    <TwoLine
                      top={<a className="link" href={`#/t/${t.id}`}>{t.login}</a>}
                      bottom={[t.accountType, t.installed ? null : "app not installed", t.overQuota ? `over ${t.overQuota} quota` : null].filter(Boolean).join(" · ")}
                    />
                  ),
                },
                { key: "status", header: "Status", shrink: true, cell: (t) => <TenantStatus status={t.status} /> },
                { key: "members", header: "Members", numeric: true, hideOnMobile: true, cell: (t) => count(t.members) },
                { key: "egress", header: "Downloads / quota", numeric: true, hideOnMobile: true, cell: (t) => `${bytes(t.usage.egressBytes)} / ${bytes(t.quotas.egressBytes)}` },
                { key: "since", header: "Since", numeric: true, hideOnMobile: true, cell: (t) => new Date(t.createdAt).toLocaleDateString(undefined, { month: "short", day: "numeric" }) },
                {
                  key: "actions",
                  header: <span className="sr-only">Actions</span>,
                  shrink: true,
                  align: "right",
                  cell: (t) => (
                    <Stack direction="row" gap={2} justify="end">
                      {t.status === "approved" ? (
                        <Button size="sm" variant="danger" onClick={() => setStatus(t, "revoked")} aria-label={`Revoke ${t.login}`}>Revoke</Button>
                      ) : (
                        <Button size="sm" variant="primary" onClick={() => setStatus(t, "approved")} aria-label={`Approve ${t.login}`}>Approve</Button>
                      )}
                      <Button size="sm" onClick={() => setEditing(t)} aria-label={`Edit quotas for ${t.login}`}>Quotas</Button>
                    </Stack>
                  ),
                },
              ]}
            />
          )}
        </TabPanel>
      </Card>
    </>
  );
}

function QuotaDialog({ tenant, onClose, onSaved }: { readonly tenant: AdminTenant; readonly onClose: () => void; readonly onSaved: () => void }) {
  const [storage, setStorage] = useState(String(tenant.quotas.storageBytes / GB));
  const [egress, setEgress] = useState(String(tenant.quotas.egressBytes / GB));
  const [ops, setOps] = useState(String(tenant.quotas.ops / 1e6));
  const [error, setError] = useState<string>();
  const save = async () => {
    try {
      await call((c) =>
        c.admin.setQuotas({ params: { tenantId: tenant.id }, payload: { storageBytes: Number(storage) * GB, egressBytes: Number(egress) * GB, ops: Math.round(Number(ops) * 1e6) } }),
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
          <Button type="submit" variant="primary">Save quotas</Button>
        </>
      }
    >
      <Stack gap={3}>
        <Input label="Storage, GB" inputMode="decimal" value={storage} onChange={(e) => setStorage(e.target.value)} hint={`Using ${bytes(tenant.usage.storageBytes)}`} />
        <Input label="Downloads per month, GB" inputMode="decimal" value={egress} onChange={(e) => setEgress(e.target.value)} hint={`Using ${bytes(tenant.usage.egressBytes)}`} />
        <Input label="Operations per month, millions" inputMode="decimal" value={ops} onChange={(e) => setOps(e.target.value)} hint={`Using ${count(tenant.usage.ops)}`} />
        {error && <Text tone="error" size="sm">{error}</Text>}
      </Stack>
    </Dialog>
  );
}

function Audit() {
  const audit = useLoad(() => call((c) => c.admin.audit()), []);
  if (audit.error) return <Problem error={audit.error} />;
  if (!audit.data) return <SkeletonCard rows={4} label="Loading the audit log" />;
  if (audit.data.length === 0) return <EmptyState title="Nothing yet" description="Approvals, revocations and quota changes appear here." />;
  return (
    <Card flush>
      <Table
        caption="Audit log"
        rows={audit.data}
        rowKey={(e) => e.id}
        columns={[
          { key: "at", header: "When", shrink: true, cell: (e) => <Text as="span" size="sm" num>{dateTime(e.at)}</Text> },
          { key: "who", header: "Who", shrink: true, cell: (e) => e.adminId },
          { key: "action", header: "Action", shrink: true, cell: (e) => <Badge mono>{e.action}</Badge> },
          { key: "tenant", header: "Account", shrink: true, hideOnMobile: true, cell: (e) => (e.tenantId ? <a className="link" href={`#/t/${e.tenantId}`}>{e.tenantId}</a> : "–") },
          { key: "detail", header: "Detail", truncate: true, hideOnMobile: true, cell: (e) => <Truncate text={e.detail} mono /> },
        ]}
      />
    </Card>
  );
}
