import type { Growth as GrowthData, TeamRequest } from "@warmbuild/api";
import { useState } from "react";
import {
  BarChart,
  Callout,
  Card,
  EmptyState,
  Grid,
  MiniMeter,
  SkeletonCard,
  Stack,
  Stat,
  Stats,
  Table,
  TabPanel,
  Tabs,
  Text,
  Truncate,
} from "../primitives/index.ts";
import { call } from "./api.ts";
import { count, dateTime, percent } from "./format.ts";
import { Problem, useLoad } from "./hooks.tsx";

const PERIODS = ["7", "30", "90"] as const;
type Period = (typeof PERIODS)[number];

export function Growth() {
  const [days, setDays] = useState<Period>("30");
  const growth = useLoad(() => call((c) => c.admin.growth({ query: { days } })), [days]);
  return (
    <Stack gap={6}>
      <Tabs
        label="Period"
        idBase="growth"
        size="sm"
        value={days}
        onChange={(v) => setDays(v as Period)}
        items={PERIODS.map((p) => ({ id: p, label: `${p} days` }))}
      />
      <TabPanel idBase="growth" id={days}>
        {growth.error ? (
          <Problem error={growth.error} onRetry={growth.reload} />
        ) : growth.data ? (
          <GrowthView g={growth.data} />
        ) : (
          <SkeletonCard rows={6} label="Loading growth" />
        )}
      </TabPanel>
      <TeamRequests />
    </Stack>
  );
}

/** Team plan requests from the pricing form, newest first: who to write back to. */
function TeamRequests() {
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

function GrowthView({ g }: { readonly g: GrowthData }) {
  const f = g.funnel;
  const steps: ReadonlyArray<readonly [string, number, string]> = [
    ["Visits", f.visits, "landing and docs page loads, bots left out"],
    ["install.sh downloads", f.installScripts, ""],
    ["New sign-ins", f.signIns, "GitHub users seen for the first time"],
    ["App installs", f.installs, "new accounts"],
    ["Approved", f.approved, "first approval, any way"],
    ["First CI job", f.ciSessions, "an Actions job signed in"],
    ["Activated", f.activated, "first cache hit"],
    ["Warm pull request", f.warmPullRequests, "first PR build with ≥ half hits"],
  ];
  const w2 = g.retention.week2;
  const w4 = g.retention.week4;
  const lastWeek = g.weeklyActive.at(-1)?.tenants ?? 0;
  return (
    <Stack gap={6}>
      {!g.eventsAvailable && (
        <Callout tone="warning">
          Analytics Engine could not be read: visits, downloads, sources and activity are missing.
          Sign-ins, installs, approvals and activation come from D1 and still show.
        </Callout>
      )}
      <Stats label="Growth at a glance">
        <Stat
          label="Warm repositories, 7 days"
          value={g.warmRepositories === null ? "–" : count(g.warmRepositories)}
          sub="a PR build with ≥ half cache hits"
        />
        <Stat label="Active accounts this week" value={count(lastWeek)} sub="any cache traffic" />
        <Stat
          label="Week-2 retention"
          value={percent(w2.retained, w2.cohort)}
          sub={`${count(w2.retained)} of ${count(w2.cohort)} activated accounts`}
        />
        <Stat
          label="Week-4 retention"
          value={percent(w4.retained, w4.cohort)}
          sub={`${count(w4.retained)} of ${count(w4.cohort)} activated accounts`}
        />
      </Stats>
      <Card
        flush
        title="Funnel"
        description={`The last ${g.days} days. Each step counts what happened in the period, so later steps can include earlier visitors.`}
      >
        <Table
          caption="Funnel"
          rows={steps}
          rowKey={(s) => s[0]}
          columns={[
            {
              key: "step",
              header: "Step",
              truncate: true,
              cell: (s) => (
                <Stack gap={0}>
                  <span>{s[0]}</span>
                  {s[2] && (
                    <Text as="span" size="sm" tone="muted">
                      {s[2]}
                    </Text>
                  )}
                </Stack>
              ),
            },
            { key: "n", header: "Count", numeric: true, cell: (s) => count(s[1]) },
            {
              key: "share",
              header: "Of visits",
              align: "right",
              shrink: true,
              cell: (s) => (
                <MiniMeter
                  label={`${s[0]} of visits`}
                  value={s[1]}
                  max={Math.max(1, f.visits)}
                  format={count}
                />
              ),
            },
            {
              key: "step-rate",
              header: "From the step before",
              numeric: true,
              hideOnMobile: true,
              cell: (s) => {
                const i = steps.indexOf(s);
                return i === 0 ? "–" : percent(s[1], steps[i - 1]![1]);
              },
            },
          ]}
        />
      </Card>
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
            rows={[...g.invites].sort(
              (a, b) => b.redemptions - a.redemptions || b.visits - a.visits,
            )}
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
    </Stack>
  );
}
