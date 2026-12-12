import type { ApiToken } from "@warmbuild/api";
import { Badge, Button, Table, Text, Truncate } from "../../primitives/index.ts";
import { date } from "../format.ts";

export function ApiTokenTable({
  tokens,
  role,
  onRevoke,
}: {
  readonly tokens: ReadonlyArray<ApiToken>;
  readonly role: "admin" | "member";
  readonly onRevoke: (token: ApiToken) => void;
}) {
  return (
    <Table
      caption="Active tokens"
      stackOnMobile
      rows={tokens}
      rowKey={(t) => t.id}
      columns={[
        {
          key: "name",
          header: "Name",
          truncate: true,
          cell: (t) => <Truncate text={t.name} />,
        },
        {
          key: "access",
          header: "Access",
          shrink: true,
          cell: (t) =>
            t.canWrite ? <Badge tone="accent">Read + write</Badge> : <Badge>Read</Badge>,
        },
        {
          key: "by",
          header: "Created by",
          hideOnMobile: true,
          cell: (t) => (
            <span className="tbl-trunc" style={{ maxWidth: 180 }} title={t.createdBy}>
              {t.createdBy}
            </span>
          ),
        },
        {
          key: "used",
          header: "Last used",
          numeric: true,
          hideOnMobile: true,
          cell: (t) =>
            t.lastUsedAt === null ? (
              <Text as="span" tone="subtle">
                Never
              </Text>
            ) : (
              date(t.lastUsedAt)
            ),
        },
        {
          key: "expires",
          header: "Expires",
          numeric: true,
          cell: (t) =>
            t.expiresAt ? (
              date(t.expiresAt)
            ) : (
              <Text as="span" tone="subtle">
                Never
              </Text>
            ),
        },
        {
          key: "actions",
          header: <span className="sr-only">Actions</span>,
          shrink: true,
          align: "right",
          hidden: role !== "admin",
          cell: (t) => (
            <Button
              size="sm"
              variant="danger"
              onClick={() => onRevoke(t)}
              aria-label={`Revoke ${t.name}`}
            >
              Revoke
            </Button>
          ),
        },
      ]}
    />
  );
}
