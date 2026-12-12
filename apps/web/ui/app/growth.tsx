import type { Growth as GrowthData } from "@warmbuild/api";
import { useState } from "react";
import { Callout, SkeletonCard, Stack, TabPanel, Tabs } from "../primitives/index.ts";
import { call } from "./api.ts";
import { GrowthFunnel, GrowthStats } from "./growth-funnel.tsx";
import { InvitePerformance, OtherEvents, WeeklyActive } from "./growth-activity.tsx";
import { DailyVisits, TrafficSources } from "./growth-traffic.tsx";
import { TeamRequests } from "./growth-team-requests.tsx";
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

function GrowthView({ g }: { readonly g: GrowthData }) {
  return (
    <Stack gap={6}>
      {!g.eventsAvailable && (
        <Callout tone="warning">
          Analytics Engine could not be read: visits, downloads, sources and activity are missing.
          Sign-ins, installs, approvals and activation come from D1 and still show.
        </Callout>
      )}
      <GrowthStats g={g} />
      <GrowthFunnel g={g} />
      <DailyVisits g={g} />
      <TrafficSources g={g} />
      <InvitePerformance g={g} />
      <WeeklyActive g={g} />
      <OtherEvents g={g} />
    </Stack>
  );
}
