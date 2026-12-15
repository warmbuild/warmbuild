import {
  Badge,
  Card,
  EmptyState,
  SkeletonTable,
  type SkeletonColumn,
  Table,
  Text,
  type Tone,
  Truncate,
} from "@warmbuild/ui";
import { auditDetailText } from "./audit-detail.ts";
import { loaders } from "../first-screen.ts";
import { dateTime } from "../format.ts";
import { Problem, useLoad } from "../hooks.tsx";

const AUDIT_ROW_HEIGHT = 40;
const AUDIT_SKELETON_ROWS = 5;
const AUDIT_SKELETON_COLUMNS: ReadonlyArray<SkeletonColumn> = [
  { width: 120 },
  { width: 124, shape: "pill" },
  { width: 120 },
  { width: 100 },
  {},
];

export function AuditLogSkeleton() {
  return (
    <SkeletonTable
      rows={AUDIT_SKELETON_ROWS}
      rowHeight={AUDIT_ROW_HEIGHT}
      columns={AUDIT_SKELETON_COLUMNS}
      label="Loading the audit log"
    />
  );
}

const ACTION_TONE: Record<string, Tone> = { "tenant.approve": "success", "tenant.revoke": "error" };

export function AuditLog() {
  const audit = useLoad(loaders.audit, [], "audit");
  const accountNames = useLoad(loaders.tenants, [], "tenants");
  const names = new Map((accountNames.data ?? []).map((t) => [t.id, t.login]));
  if (audit.error) return <Problem error={audit.error} onRetry={audit.reload} />;
  const namesPending = accountNames.data === undefined && accountNames.error === undefined;
  if (!audit.data || namesPending) {
    return <AuditLogSkeleton />;
  }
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
            cell: (e) => <Truncate text={auditDetailText(e.detail)} mono />,
          },
        ]}
      />
    </Card>
  );
}
