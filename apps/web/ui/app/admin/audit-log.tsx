import {
  Badge,
  Card,
  EmptyState,
  SkeletonTable,
  Table,
  Text,
  type Tone,
  Truncate,
} from "../../primitives/index.ts";
import { call } from "../api.ts";
import { dateTime } from "../format.ts";
import { Problem, useLoad } from "../hooks.tsx";

const ACTION_TONE: Record<string, Tone> = { "tenant.approve": "success", "tenant.revoke": "error" };

export function AuditLog() {
  const audit = useLoad(() => call((c) => c.admin.audit()), []);
  const accountNames = useLoad(() => call((c) => c.admin.tenants()), []);
  const names = new Map((accountNames.data ?? []).map((t) => [t.id, t.login]));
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
