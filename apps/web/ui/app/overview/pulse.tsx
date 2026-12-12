import type { DayStats, Stats as StatsData } from "@warmbuild/api";
import { useState } from "react";
import {
  Card,
  EmptyState,
  Figure,
  FigureRow,
  HeatBars,
  HitRate,
  MiniFigure,
  Stack,
  Table,
  TabPanel,
  Tabs,
  Text,
} from "../../primitives/index.ts";
import { bytes, count, duration, percent, plural } from "../format.ts";

const rate = (days: ReadonlyArray<DayStats>) => {
  const hits = days.reduce((a, d) => a + d.hits, 0);
  const all = hits + days.reduce((a, d) => a + d.misses, 0);
  return all > 0 ? hits / all : null;
};

export function Pulse({ stats }: { readonly stats: StatsData }) {
  const [view, setView] = useState("chart");
  const days = stats.days;
  const total = days.reduce(
    (a, d) => ({
      builds: a.builds + d.builds,
      hits: a.hits + d.hits,
      misses: a.misses + d.misses,
      down: a.down + d.bytesDown,
    }),
    { builds: 0, hits: 0, misses: 0, down: 0 },
  );
  const week = rate(days.slice(-7));
  const before = rate(days.slice(-14, -7));
  const delta = week !== null && before !== null ? Math.round((week - before) * 100) : null;
  return (
    <Card>
      <Stack gap={6}>
        <Stack direction="row" gap={8} wrap align="end" justify="between">
          <Figure
            label="Cache hit rate, last 30 days"
            value={percent(total.hits, total.hits + total.misses)}
            warm
            delta={
              delta === null
                ? undefined
                : {
                    text: `${delta > 0 ? "+" : delta < 0 ? "−" : "±"}${Math.abs(delta)} pts this week`,
                    good: delta >= 0,
                  }
            }
            sub={`${count(total.hits)} hits, ${count(total.misses)} misses`}
          />
          <FigureRow>
            <MiniFigure
              label="Time saved"
              value={duration(stats.timeSavedMs)}
              sub="hits × average miss cost"
            />
            <MiniFigure label="Builds" value={count(total.builds)} sub="CI and Macs" />
            <MiniFigure label="Downloaded" value={bytes(total.down)} sub="from the cache" />
          </FigureRow>
        </Stack>
        {days.length === 0 ? (
          <EmptyState
            icon="chart"
            title="No builds in the last 30 days"
            description="Builds appear here after the first job or Mac build that uses the cache."
          />
        ) : (
          <Stack gap={3}>
            <Stack direction="row" gap={3} justify="between" align="center" wrap>
              <Text size="sm" tone="muted">
                Builds per day, coloured by that day’s hit rate. Hover a day for its numbers.
              </Text>
              <Tabs
                label="View"
                idBase="days"
                size="sm"
                value={view}
                onChange={setView}
                items={[
                  { id: "chart", label: "Chart" },
                  { id: "table", label: "Table" },
                ]}
              />
            </Stack>
            <TabPanel idBase="days" id={view}>
              {view === "chart" ? <DaysChart days={days} /> : <DaysTable days={days} />}
            </TabPanel>
          </Stack>
        )}
      </Stack>
    </Card>
  );
}

function DaysChart({ days }: { readonly days: ReadonlyArray<DayStats> }) {
  const max = Math.max(1, ...days.map((d) => d.builds));
  return (
    <HeatBars
      label={`Builds per day over the last ${days.length} days, coloured by hit rate. The table view lists each day.`}
      axis={[days[0]?.day, `max ${count(max)} builds`, days.at(-1)?.day]}
      legend={["50% or less", "100% hits"]}
      bars={days.map((d) => ({
        key: d.day,
        value: d.builds,
        share: d.hits + d.misses > 0 ? d.hits / (d.hits + d.misses) : null,
        tip: (
          <>
            <b>{d.day}</b>
            <br />
            {plural(d.builds, "build")} · {percent(d.hits, d.hits + d.misses)} hits
            <br />
            {count(d.hits)} hits · {count(d.misses)} misses · {bytes(d.bytesDown)} down
          </>
        ),
      }))}
    />
  );
}

function DaysTable({ days }: { readonly days: ReadonlyArray<DayStats> }) {
  return (
    <Card flush>
      <Table
        caption="Builds per day"
        dense
        rows={[...days].reverse()}
        rowKey={(d) => d.day}
        columns={[
          {
            key: "day",
            header: "Day",
            cell: (d) => (
              <Text as="span" num size="sm">
                {d.day}
              </Text>
            ),
          },
          {
            key: "builds",
            header: "Builds",
            numeric: true,
            cell: (d) => count(d.builds),
          },
          {
            key: "rate",
            header: "Hit rate",
            numeric: true,
            cell: (d) => <HitRate hits={d.hits} misses={d.misses} />,
          },
          {
            key: "hits",
            header: "Hits",
            numeric: true,
            hideOnMobile: true,
            cell: (d) => count(d.hits),
          },
          {
            key: "misses",
            header: "Misses",
            numeric: true,
            hideOnMobile: true,
            cell: (d) => count(d.misses),
          },
          {
            key: "down",
            header: "Downloaded",
            numeric: true,
            hideOnMobile: true,
            cell: (d) => bytes(d.bytesDown),
          },
        ]}
      />
    </Card>
  );
}
