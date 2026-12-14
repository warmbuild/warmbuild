import type { Tenant } from "@warmbuild/api";
import { useMemo } from "react";
import { Card, EmptyState, Grid, LinkButton, RankList, SkeletonCard, Stack } from "@warmbuild/ui";
import { fillStateOf, showsChecklist } from "./first-warm.ts";
import { ago, plural } from "../format.ts";
import { insightsKey, tenantKey, tenantLoaders } from "../first-screen.ts";
import { Problem, useLoad } from "../hooks.tsx";
import { CreditsCard } from "../invites/credits.tsx";
import { GetStarted } from "./get-started.tsx";
import { LatestJobs } from "./latest-jobs.tsx";
import { Pulse } from "./pulse.tsx";
import { SlowestTargets } from "./slowest-targets.tsx";
import { Usage } from "./usage.tsx";
import { Workflow } from "./workflow.tsx";

const PULSE_HEIGHT = 430;
const PULSE_CHART_HEIGHT = 180;
const JOBS_ROW_HEIGHT = 437;
const SKELETON_LINES = 6;

/** What the Overview draws before its data arrives: the hit-rate card with its chart over the two
 * cards of the latest job, at the heights they take once loaded. */
export function OverviewSkeleton() {
  return (
    <Stack gap={6}>
      <SkeletonCard
        bars
        figures
        rowHeight={PULSE_CHART_HEIGHT}
        minHeight={PULSE_HEIGHT}
        label="Loading build statistics"
      />
      <Grid min={420} gap={6}>
        <SkeletonCard
          rows={SKELETON_LINES}
          minHeight={JOBS_ROW_HEIGHT}
          label="Loading the latest jobs"
        />
        <SkeletonCard
          rows={SKELETON_LINES}
          minHeight={JOBS_ROW_HEIGHT}
          label="Loading the slowest targets"
        />
      </Grid>
    </Stack>
  );
}

export function Overview({
  tenant,
  actionRef,
  installUrl,
}: {
  readonly tenant: Tenant;
  readonly actionRef: string;
  readonly installUrl: string | null;
}) {
  const loads = tenantLoaders(tenant.id);
  const stats = useLoad(loads.stats, [tenant.id], tenantKey("stats", tenant.id));
  const repos = useLoad(loads.repositories, [tenant.id], tenantKey("repositories", tenant.id));
  const sorted = useMemo(
    () => [...(repos.data ?? [])].sort((a, b) => b.lastAt - a.lastAt),
    [repos.data],
  );
  const recent = sorted[0]?.repository;
  const insights = useLoad(
    () => (recent ? loads.insights(recent) : Promise.resolve(null)),
    [tenant.id, recent],
    recent ? insightsKey(tenant.id, recent) : undefined,
  );

  if (stats.error) return <Problem error={stats.error} onRetry={stats.reload} />;
  if (!stats.data || !repos.data) return <OverviewSkeleton />;

  const built = stats.data.days.some((d) => d.builds > 0);
  const reported = sorted.length > 0;
  const workflow = <Workflow actionRef={actionRef} tenantId={tenant.id} />;
  const jobs = insights.data?.jobs ?? [];
  const checklistKnown = !reported || insights.data != null;
  const getStarted = (
    <GetStarted
      tenant={tenant}
      installUrl={installUrl}
      workflow={workflow}
      available={stats.data.available}
      actionAdded={built || reported}
      fill={fillStateOf(jobs, stats.data.days)}
      lastReportedRepository={recent}
    />
  );

  if (!built && !reported) {
    return (
      <Stack gap={6}>
        {getStarted}
        <Usage tenant={tenant} />
        <CreditsCard tenant={tenant} />
      </Stack>
    );
  }

  return (
    <Stack gap={6}>
      {checklistKnown && showsChecklist(jobs) && getStarted}
      {stats.data.available ? (
        <Pulse stats={stats.data} />
      ) : (
        <EmptyState
          icon="chart"
          level={2}
          title="Build statistics are not available on this stage"
        />
      )}
      {reported ? (
        <Grid min={420} gap={6}>
          <LatestJobs
            repository={recent!}
            tenantId={tenant.id}
            insights={insights.data}
            error={insights.error}
            onRetry={insights.reload}
          />
          <SlowestTargets
            repository={recent!}
            report={insights.data?.latest}
            loading={!insights.data && !insights.error}
          />
        </Grid>
      ) : (
        <Card title="CI report">
          <EmptyState
            icon="chart"
            title="Builds use the cache; no CI report yet"
            description="The Action uploads a report after each job: where its minutes went, the slowest targets and tests, and what to fix. Reports need the Action’s post step, which runs by itself once the step is in the job."
            action={
              <LinkButton size="sm" href="/docs/ci-report/">
                How the CI report works
              </LinkButton>
            }
          />
        </Card>
      )}
      {sorted.length > 1 && (
        <Card
          title="Repositories"
          description="Every repository that uploaded a CI report, most recent first."
        >
          <RankList
            label="Repositories"
            rows={sorted.map((r) => ({
              key: r.repository,
              name: r.repository,
              sub: `last report ${ago(r.lastAt)}`,
              value: plural(r.reports, "report"),
              size: r.reports / Math.max(...sorted.map((x) => x.reports)),
              href: `#/t/${tenant.id}/ci/${r.repository.split("/").map(encodeURIComponent).join("/")}`,
            }))}
          />
        </Card>
      )}
      <Card
        title="Add the Action to another workflow"
        description={
          <>
            Put the step before <code>xcodebuild</code>. The job needs <code>id-token: write</code>{" "}
            to sign in.
          </>
        }
      >
        {workflow}
      </Card>
      <Usage tenant={tenant} />
      <CreditsCard tenant={tenant} />
    </Stack>
  );
}
