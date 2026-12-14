import type { Growth as GrowthData } from "@warmbuild/api";
import { useState } from "react";
import {
  Callout,
  SkeletonCard,
  SkeletonStats,
  SkeletonTable,
  Stack,
  TabPanel,
  Tabs,
} from "@warmbuild/ui";
import { loaders, OPENING_GROWTH_DAYS } from "../first-screen.ts";
import { GrowthFunnel, GrowthStats } from "./funnel.tsx";
import { InvitePerformance, OtherEvents, WeeklyActive } from "./activity.tsx";
import { DailyVisits, TrafficSources } from "./traffic.tsx";
import { TeamRequests } from "./team-requests.tsx";
import { Problem, useLoad } from "../hooks.tsx";

const PERIODS = ["7", "30", "90"] as const;
type Period = (typeof PERIODS)[number];
const DEFAULT_PERIOD: Period = "30";
const FUNNEL_STEPS = 8;
const FUNNEL_ROW_HEIGHT = 52;
const CHART_HEIGHT = 166;
const REQUEST_ROWS = 2;

function PeriodTabs({
  days,
  onChange,
}: {
  readonly days: Period;
  readonly onChange: (days: Period) => void;
}) {
  return (
    <Tabs
      label="Period"
      idBase="growth"
      size="sm"
      variant="segmented"
      value={days}
      onChange={(v) => onChange(v as Period)}
      items={PERIODS.map((p) => ({ id: p, label: `${p} days` }))}
    />
  );
}

export function Growth() {
  const [days, setDays] = useState<Period>(DEFAULT_PERIOD);
  const growth = useLoad(
    () => loaders.growth(days),
    [days],
    days === OPENING_GROWTH_DAYS ? "growth" : undefined,
  );
  return (
    <Stack gap={6}>
      <PeriodTabs days={days} onChange={setDays} />
      <TabPanel idBase="growth" id={days}>
        {growth.error ? (
          <Problem error={growth.error} onRetry={growth.reload} />
        ) : growth.data ? (
          <GrowthView g={growth.data} />
        ) : (
          <GrowthSkeleton />
        )}
      </TabPanel>
      <TeamRequests />
    </Stack>
  );
}

function GrowthSkeleton() {
  return (
    <Stack gap={6}>
      <SkeletonStats label="Loading growth" />
      <SkeletonTable
        titled
        rows={FUNNEL_STEPS}
        rowHeight={FUNNEL_ROW_HEIGHT}
        label="Loading the funnel"
      />
      <SkeletonCard bars rowHeight={CHART_HEIGHT} label="Loading visits" />
    </Stack>
  );
}

/** The Growth tab before the account is known: the same period switch and blocks, without a
 * request of its own. */
export function GrowthLoading() {
  return (
    <Stack gap={6}>
      <PeriodTabs days={DEFAULT_PERIOD} onChange={() => undefined} />
      <GrowthSkeleton />
      <SkeletonTable titled rows={REQUEST_ROWS} label="Loading Team plan requests" />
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
