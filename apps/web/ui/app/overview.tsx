import type { DayStats, Stats as StatsData, Tenant } from "@warmbuild/api";
import { useState } from "react";
import { BarChart, Card, CodeBlock, EmptyState, Grid, Meter, SkeletonCard, Stack, Stat, Stats, Table, TabPanel, Tabs, Text } from "../primitives/index.ts";
import { call } from "./api.ts";
import { bytes, count, dateTime, duration, percent } from "./format.ts";
import { Problem, useLoad } from "./hooks.tsx";
import { CreditsCard } from "./invites.tsx";

export function Overview({ tenant, actionRef }: { readonly tenant: Tenant; readonly actionRef: string }) {
  const stats = useLoad(() => call((c) => c.account.stats({ params: { tenantId: tenant.id } })), [tenant.id]);
  return (
    <Stack gap={6}>
      {stats.error ? <Problem error={stats.error} onRetry={stats.reload} /> : stats.data ? <StatsView stats={stats.data} /> : <SkeletonCard rows={3} label="Loading build statistics" />}
      <Card
        title="Add the Action to a workflow"
        description={<>Put the step before <code>xcodebuild</code>. The job needs <code>id-token: write</code> to sign in.</>}
      >
        <Stack gap={3}>
          <CodeBlock
            name=".github/workflows/build.yml"
            added={[2, 6]}
            copyLabel="Copy workflow"
            code={`permissions:
  id-token: write
  contents: read
steps:
  - uses: actions/checkout@v5
  - uses: ${actionRef}
  - run: xcodebuild build -scheme App -destination 'generic/platform=iOS Simulator'`}
          />
          <Text size="sm" tone="muted">
            By default, pushes to each repository’s default branch write to the cache and everything else only reads. Change that under <a href={`#/t/${tenant.id}/rules`}>Write rules</a>. More in the <a href="/docs/">docs</a>.
          </Text>
        </Stack>
      </Card>
      <Usage tenant={tenant} />
      <CreditsCard tenant={tenant} />
    </Stack>
  );
}

function StatsView({ stats }: { readonly stats: StatsData }) {
  if (!stats.available) return <EmptyState icon="chart" level={2} title="Build statistics are not available on this stage" />;
  const total = stats.days.reduce(
    (a, d) => ({ builds: a.builds + d.builds, hits: a.hits + d.hits, misses: a.misses + d.misses, down: a.down + d.bytesDown }),
    { builds: 0, hits: 0, misses: 0, down: 0 },
  );
  return (
    <Stack gap={6}>
      <Stats label="Last 30 days">
        <Stat label="Builds, 30 days" value={count(total.builds)} />
        <Stat label="Cache hit rate" value={percent(total.hits, total.hits + total.misses)} sub={`${count(total.hits)} hits, ${count(total.misses)} misses`} />
        <Stat label="Downloaded" value={bytes(total.down)} />
        <Stat label="Time saved" value={duration(stats.timeSavedMs)} sub="estimate: hits × average miss cost" />
      </Stats>
      <Card title="Builds per day" description="Hover a day for its hits and misses.">
        {stats.days.length === 0 ? <EmptyState icon="chart" title="No builds yet" description="Builds appear here after the first job that uses the Action." /> : <DayChart days={stats.days} />}
      </Card>
    </Stack>
  );
}

function DayChart({ days }: { readonly days: ReadonlyArray<DayStats> }) {
  const [view, setView] = useState("chart");
  const max = Math.max(1, ...days.map((d) => d.builds));
  return (
    <Stack gap={3}>
      <Tabs label="View" idBase="days" size="sm" value={view} onChange={setView} items={[{ id: "chart", label: "Chart" }, { id: "table", label: "Table" }]} />
      <TabPanel idBase="days" id={view}>
        {view === "chart" ? (
          <BarChart
            label="Builds per day"
            axis={[days[0]?.day, `max ${count(max)}`, days.at(-1)?.day]}
            bars={days.map((d) => ({ key: d.day, value: d.builds, tip: `${d.day}: ${count(d.builds)} builds · ${count(d.hits)} hits · ${count(d.misses)} misses` }))}
          />
        ) : (
          <Card flush>
            <Table
              caption="Builds per day"
              dense
              rows={[...days].reverse()}
              rowKey={(d) => d.day}
              columns={[
                { key: "day", header: "Day", cell: (d) => <Text as="span" num size="sm">{d.day}</Text> },
                { key: "builds", header: "Builds", numeric: true, cell: (d) => count(d.builds) },
                { key: "hits", header: "Hits", numeric: true, cell: (d) => count(d.hits) },
                { key: "misses", header: "Misses", numeric: true, cell: (d) => count(d.misses) },
                { key: "down", header: "Downloaded", numeric: true, hideOnMobile: true, cell: (d) => bytes(d.bytesDown) },
              ]}
            />
          </Card>
        )}
      </TabPanel>
    </Stack>
  );
}

function Usage({ tenant }: { readonly tenant: Tenant }) {
  return (
    <Card title="Quotas" description={tenant.usageSweptAt ? `Updated ${dateTime(tenant.usageSweptAt)}.` : "Usage has not been measured yet."}>
      <Grid min={220} gap={6}>
        <Meter label="Storage (written, 14 days)" value={tenant.usage.storageBytes} max={tenant.quotas.storageBytes} format={bytes} />
        <Meter label="Downloads this month" value={tenant.usage.egressBytes} max={tenant.quotas.egressBytes} format={bytes} />
        <Meter label="Operations this month" value={tenant.usage.ops} max={tenant.quotas.ops} format={count} />
      </Grid>
    </Card>
  );
}
