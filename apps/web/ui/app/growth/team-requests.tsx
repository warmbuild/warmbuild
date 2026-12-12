import type { TeamRequest } from "@warmbuild/api";
import { Card, EmptyState, SkeletonCard, Table, Text, Truncate } from "../../primitives/index.ts";
import { call } from "../api.ts";
import { dateTime } from "../format.ts";
import { Problem, useLoad } from "../hooks.tsx";

export function TeamRequests() {
  const requests = useLoad(() => call((c) => c.admin.teamRequests()), []);
  if (requests.error) return <Problem error={requests.error} onRetry={requests.reload} />;
  if (!requests.data) return <SkeletonCard rows={3} label="Loading Team plan requests" />;
  return (
    <Card flush title="Team plan requests" description="From the pricing form, newest first.">
      {requests.data.length === 0 ? (
        <EmptyState icon="inbox" title="No requests yet" />
      ) : (
        <TeamRequestTable rows={requests.data} />
      )}
    </Card>
  );
}

function TeamRequestTable({ rows }: { readonly rows: ReadonlyArray<TeamRequest> }) {
  return (
    <Table
      caption="Team plan requests"
      dense
      stackOnMobile
      rows={rows}
      rowKey={(r) => r.id}
      columns={[
        {
          key: "at",
          header: "When",
          shrink: true,
          cell: (r) => (
            <Text as="span" size="sm" tone="muted" num>
              {dateTime(r.createdAt)}
            </Text>
          ),
        },
        {
          key: "email",
          header: "Email",
          truncate: true,
          cell: (r) => (
            <a className="link" href={`mailto:${r.email}`}>
              {r.email}
            </a>
          ),
        },
        { key: "org", header: "GitHub", truncate: true, cell: (r) => r.organization || "–" },
        { key: "size", header: "Size", shrink: true, cell: (r) => r.size || "–" },
        {
          key: "note",
          header: "Note",
          truncate: true,
          hideOnMobile: true,
          cell: (r) => (r.note ? <Truncate text={r.note} /> : "–"),
        },
      ]}
    />
  );
}
