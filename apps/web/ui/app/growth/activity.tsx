import type { Growth as GrowthData } from "@warmbuild/api";
import { BarChart, Card, EmptyState, Table, Text } from "../../primitives/index.ts";
import { count, percent } from "../format.ts";

export function InvitePerformance({ g }: { readonly g: GrowthData }) {
  return (
    <Card
      flush
      title="Invite links"
      description={`Visits and redemptions in the last ${g.days} days.`}
    >
      {g.invites.length === 0 ? (
        <EmptyState
          icon="inbox"
          title="No invite links"
          description={
            <>
              Create one under <a href="#/admin/invites">Invite links</a>.
            </>
          }
        />
      ) : (
        <Table
          caption="Invite link performance"
          dense
          stackOnMobile
          rows={[...g.invites].sort((a, b) => b.redemptions - a.redemptions || b.visits - a.visits)}
          rowKey={(i) => i.code}
          columns={[
            {
              key: "code",
              header: "Link",
              truncate: true,
              cell: (i) => (
                <>
                  <code>/r/{i.code}</code>
                  {i.label && (
                    <Text as="span" size="sm" tone="muted">
                      {" "}
                      {i.label}
                    </Text>
                  )}
                </>
              ),
            },
            { key: "visits", header: "Visits", numeric: true, cell: (i) => count(i.visits) },
            { key: "red", header: "Redeemed", numeric: true, cell: (i) => count(i.redemptions) },
            {
              key: "conv",
              header: "Conversion",
              numeric: true,
              hideOnMobile: true,
              cell: (i) => percent(i.redemptions, i.visits),
            },
            {
              key: "total",
              header: "All time",
              numeric: true,
              hideOnMobile: true,
              cell: (i) => `${count(i.totalRedemptions)} / ${count(i.maxRedemptions)}`,
            },
          ]}
        />
      )}
    </Card>
  );
}

export function WeeklyActive({ g }: { readonly g: GrowthData }) {
  return (
    <Card
      title="Weekly active accounts"
      description="Accounts with any cache traffic, per week starting Monday (UTC)."
    >
      {!g.usageAvailable ? (
        <Text tone="muted">The usage dataset could not be read.</Text>
      ) : (
        <BarChart
          label="Weekly active accounts"
          axis={[
            g.weeklyActive[0]?.week,
            `max ${count(Math.max(0, ...g.weeklyActive.map((w) => w.tenants)))}`,
            g.weeklyActive.at(-1)?.week,
          ]}
          bars={g.weeklyActive.map((w) => ({
            key: w.week,
            value: w.tenants,
            tip: `Week of ${w.week}: ${count(w.tenants)} accounts`,
          }))}
        />
      )}
    </Card>
  );
}

export function OtherEvents({ g }: { readonly g: GrowthData }) {
  return (
    <Card
      flush
      title="Other events"
      description="Everything recorded in the period, by name and kind."
    >
      <Table
        caption="Event counts"
        dense
        rows={Object.entries(g.events).sort((a, b) => a[0].localeCompare(b[0]))}
        rowKey={(e) => e[0]}
        columns={[
          { key: "name", header: "Event", truncate: true, cell: (e) => <code>{e[0]}</code> },
          { key: "n", header: "Count", numeric: true, cell: (e) => count(e[1]) },
        ]}
      />
    </Card>
  );
}
