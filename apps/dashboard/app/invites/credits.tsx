import type { Tenant } from "@warmbuild/api";
import { Card, Table } from "@warmbuild/ui";
import { call } from "../api.ts";
import { date, usd } from "../format.ts";
import { Problem, useLoad } from "../hooks.tsx";

export function CreditsCard({ tenant }: { readonly tenant: Tenant }) {
  const credits = useLoad(
    () => call((c) => c.account.credits({ params: { tenantId: tenant.id } })),
    [tenant.id],
    `credits:${tenant.id}`,
  );
  if (credits.error) return <Problem error={credits.error} onRetry={credits.reload} />;
  if (!credits.data || (credits.data.entries.length === 0 && !tenant.inviteCode)) return null;
  const { balanceCents, entries } = credits.data;
  return (
    <Card
      flush={entries.length > 0}
      title="Credits"
      description={
        <>
          Balance {usd(balanceCents)}. Nothing is charged yet; credit counts against usage once
          billing starts.
          {tenant.inviteCode && (
            <>
              {" "}
              The account joined through <code>/r/{tenant.inviteCode}</code>.
            </>
          )}
        </>
      }
    >
      {entries.length > 0 && (
        <Table
          caption="Credit history"
          dense
          rows={entries}
          rowKey={(e) => e.id}
          columns={[
            {
              key: "what",
              header: "From",
              truncate: true,
              cell: (e) =>
                e.reason === "invite" ? (
                  <>
                    Invite link <code>/r/{e.inviteCode}</code>
                  </>
                ) : (
                  e.note || e.reason
                ),
            },
            { key: "amount", header: "Amount", numeric: true, cell: (e) => usd(e.amountCents) },
            { key: "at", header: "Date", numeric: true, cell: (e) => date(e.createdAt) },
          ]}
        />
      )}
    </Card>
  );
}
