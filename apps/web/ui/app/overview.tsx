import type { Tenant } from "@warmbuild/api";
import { useMemo } from "react";
import {
  Card,
  EmptyState,
  Grid,
  LinkButton,
  RankList,
  SkeletonCard,
  Stack,
} from "../primitives/index.ts";
import { call } from "./api.ts";
import { fillStateOf, showsChecklist } from "./first-warm.ts";
import { ago, plural } from "./format.ts";
import { Problem, useLoad } from "./hooks.tsx";
import { CreditsCard } from "./invites-credits.tsx";
import { GetStarted } from "./overview-get-started.tsx";
import { LatestJobs } from "./overview-latest-jobs.tsx";
import { Pulse } from "./overview-pulse.tsx";
import { SlowestTargets } from "./overview-slowest-targets.tsx";
import { Usage } from "./overview-usage.tsx";
import { Workflow } from "./overview-workflow.tsx";

export function Overview({
  tenant,
  actionRef,
  installUrl,
}: {
  readonly tenant: Tenant;
  readonly actionRef: string;
  readonly installUrl: string | null;
}) {
  const stats = useLoad(
    () => call((c) => c.account.stats({ params: { tenantId: tenant.id } })),
    [tenant.id],
  );
  const repos = useLoad(
    () => call((c) => c.account.repositories({ params: { tenantId: tenant.id } })),
    [tenant.id],
  );
  const sorted = useMemo(
    () => [...(repos.data ?? [])].sort((a, b) => b.lastAt - a.lastAt),
    [repos.data],
  );
  const recent = sorted[0]?.repository;
  const insights = useLoad(
    () =>
      recent
        ? call((c) =>
            c.account.insights({ params: { tenantId: tenant.id }, query: { repository: recent } }),
          )
        : Promise.resolve(null),
    [tenant.id, recent],
  );

  if (stats.error) return <Problem error={stats.error} onRetry={stats.reload} />;
  if (!stats.data || !repos.data) return <SkeletonCard rows={4} label="Loading build statistics" />;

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
