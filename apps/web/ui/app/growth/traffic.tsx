import type { Growth as GrowthData } from "@warmbuild/api";
import { BarChart, Card, EmptyState, Grid, Table } from "../../primitives/index.ts";
import { count } from "../format.ts";

export function DailyVisits({ g }: { readonly g: GrowthData }) {
  return (
    <Card
      title="Per day"
      description="Visits; hover a day for downloads, sign-ins, installs and activations."
    >
      <BarChart
        label="Visits per day"
        axis={[
          g.daily[0]?.day,
          `max ${count(Math.max(0, ...g.daily.map((d) => d.visits)))}`,
          g.daily.at(-1)?.day,
        ]}
        bars={g.daily.map((d) => ({
          key: d.day,
          value: d.visits,
          tip: `${d.day}: ${count(d.visits)} visits · ${count(d.installScripts)} install.sh · ${count(d.signIns)} sign-ins · ${count(d.installs)} installs · ${count(d.activated)} activated`,
        }))}
      />
    </Card>
  );
}

export function TrafficSources({ g }: { readonly g: GrowthData }) {
  return (
    <Grid min={320}>
      <Card flush title="Top referrers">
        {g.referrers.length === 0 ? (
          <EmptyState icon="chart" title="No referrers yet" />
        ) : (
          <Table
            caption="Top referrers"
            dense
            rows={g.referrers}
            rowKey={(r) => r.host}
            columns={[
              { key: "host", header: "Site", truncate: true, cell: (r) => r.host },
              { key: "n", header: "Visits", numeric: true, cell: (r) => count(r.visits) },
            ]}
          />
        )}
      </Card>
      <Card flush title="Campaigns" description="utm_source, utm_medium, utm_campaign">
        {g.campaigns.length === 0 ? (
          <EmptyState icon="chart" title="No tagged visits yet" />
        ) : (
          <Table
            caption="Campaigns"
            dense
            rows={g.campaigns}
            rowKey={(r) => `${r.source}/${r.medium}/${r.campaign}`}
            columns={[
              {
                key: "c",
                header: "Source / medium / campaign",
                truncate: true,
                cell: (r) => [r.source || "–", r.medium || "–", r.campaign || "–"].join(" / "),
              },
              { key: "n", header: "Visits", numeric: true, cell: (r) => count(r.visits) },
            ]}
          />
        )}
      </Card>
    </Grid>
  );
}
