import type { Growth as GrowthData } from "@warmbuild/api";
import { Card, MiniMeter, Stack, Stat, Stats, Table, Text } from "@warmbuild/ui";
import { count, percent } from "../format.ts";

type FunnelStep = readonly [string, number, string];

const funnelSteps = (g: GrowthData): ReadonlyArray<FunnelStep> => {
  const f = g.funnel;
  return [
    ["Visits", f.visits, "landing and docs page loads, bots left out"],
    ["install.sh downloads", f.installScripts, ""],
    ["New sign-ins", f.signIns, "GitHub users seen for the first time"],
    ["App installs", f.installs, "new accounts"],
    ["Approved", f.approved, "first approval, any way"],
    ["First CI job", f.ciSessions, "an Actions job signed in"],
    ["Activated", f.activated, "first cache hit"],
    ["Warm pull request", f.warmPullRequests, "first PR build with ≥ half hits"],
  ];
};

export function GrowthStats({ g }: { readonly g: GrowthData }) {
  const w2 = g.retention.week2;
  const w4 = g.retention.week4;
  const lastWeek = g.weeklyActive.at(-1)?.tenants ?? 0;
  return (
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
  );
}

export function GrowthFunnel({ g }: { readonly g: GrowthData }) {
  const f = g.funnel;
  const steps = funnelSteps(g);
  return (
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
                plain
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
  );
}
