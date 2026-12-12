import type {
  CiReport,
  DayStats,
  Insights,
  JobRow,
  Stats as StatsData,
  Tenant,
} from "@warmbuild/api";
import { changeText, clock, comparedText, savedText, speedupOf } from "@warmbuild/api/speedup";
import { useMemo, useState } from "react";
import {
  Badge,
  Card,
  CodeBlock,
  EmptyState,
  Figure,
  FigureRow,
  Grid,
  HeatBars,
  HitRate,
  LinkButton,
  Meter,
  MiniFigure,
  RankList,
  SkeletonCard,
  Stack,
  Steps,
  Table,
  TabPanel,
  Tabs,
  Text,
  TwoLine,
} from "../primitives/index.ts";
import { call } from "./api.ts";
import { jobLabel } from "./ci-jobs.ts";
import { FillCache } from "./fill-cache.tsx";
import { type FillState, fillStateOf, showsChecklist } from "./first-warm.ts";
import { ago, bytes, count, dateTime, duration, percent, plural } from "./format.ts";
import { Problem, useLoad } from "./hooks.tsx";
import { CreditsCard } from "./invites.tsx";

// The account's front page: how warm its builds are, what CI did last, and what is slowest. Until
// the first CI run that reads the cache, a checklist of the steps that get there leads it.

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
  // Until the newest repository's jobs are in, whether a run read the cache is unknown.
  const checklistKnown = !reported || insights.data != null;
  const getStarted = (
    <GetStarted
      tenant={tenant}
      installUrl={installUrl}
      workflow={workflow}
      available={stats.data.available}
      added={built || reported}
      fill={fillStateOf(jobs, stats.data.days)}
      repository={recent}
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

// Hit rate over a window of days, or null when nothing was looked up.
const rate = (days: ReadonlyArray<DayStats>) => {
  const hits = days.reduce((a, d) => a + d.hits, 0);
  const all = hits + days.reduce((a, d) => a + d.misses, 0);
  return all > 0 ? hits / all : null;
};

function Pulse({ stats }: { readonly stats: StatsData }) {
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
  const max = Math.max(1, ...days.map((d) => d.builds));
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
              {view === "chart" ? (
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
              ) : (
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
              )}
            </TabPanel>
          </Stack>
        )}
      </Stack>
    </Card>
  );
}

const ciHref = (tenantId: string, repository: string) =>
  `#/t/${tenantId}/ci/${repository.split("/").map(encodeURIComponent).join("/")}`;

const tests = (j: JobRow) =>
  j.failed > 0 ? (
    <Badge tone="error" dot>
      {j.failed} failed
    </Badge>
  ) : j.passed > 0 ? (
    <Text as="span" size="sm" tone="muted">
      {count(j.passed)} passed
    </Text>
  ) : (
    <Text as="span" size="sm" tone="muted">
      –
    </Text>
  );

// A job's time against the same job's runs before the cache (speedup.ts), as two lines.
function JobTime({
  job,
  earlier,
}: {
  readonly job: JobRow;
  readonly earlier: ReadonlyArray<JobRow>;
}) {
  const speedup = speedupOf(job, earlier);
  if (!speedup) return <>{duration(job.wallMs)}</>;
  switch (speedup.kind) {
    case "compared":
      return (
        <TwoLine
          top={`${clock(speedup.beforeMs)} → ${clock(speedup.afterMs)}`}
          bottom={changeText(speedup.beforeMs, speedup.afterMs)}
        />
      );
    case "no-baseline":
      return <TwoLine top={clock(speedup.afterMs)} bottom="no before yet" />;
    case "cold":
      break;
  }
  return <TwoLine top={clock(speedup.wallMs)} bottom="no hits" />;
}

// The jobs the dashboard shows, each with the jobs before it (the list is newest first).
const SHOWN_JOBS = 6;

function LatestJobs({
  repository,
  tenantId,
  insights,
  error,
  onRetry,
}: {
  readonly repository: string;
  readonly tenantId: string;
  readonly insights: Insights | null | undefined;
  readonly error: unknown;
  readonly onRetry: () => void;
}) {
  const open = (
    <LinkButton size="sm" variant="ghost" href={ciHref(tenantId, repository)}>
      CI report →
    </LinkButton>
  );
  return (
    <Card
      title="Latest CI jobs"
      description={
        <>
          In{" "}
          <Text as="span" mono size="sm">
            {repository}
          </Text>
          , newest first.
        </>
      }
      actions={open}
      table={
        error ? (
          <div className="card-pad">
            <Problem error={error} onRetry={onRetry} />
          </div>
        ) : !insights ? (
          <div className="card-pad">
            <SkeletonCard rows={4} label="Loading the latest jobs" />
          </div>
        ) : (
          <Table
            caption={`Latest CI jobs in ${repository}`}
            rows={insights.jobs.slice(0, SHOWN_JOBS)}
            rowKey={(j) => j.id}
            columns={[
              {
                key: "job",
                header: "Job",
                truncate: true,
                cell: (j) => (
                  <TwoLine
                    top={
                      <a
                        className="link"
                        href={`https://github.com/${repository}/actions/runs/${j.runId}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {jobLabel(j)}
                      </a>
                    }
                    bottom={`${j.workflow} / ${j.job} · ${ago(j.createdAt)}`}
                  />
                ),
              },
              {
                key: "time",
                header: "Before → after",
                numeric: true,
                cell: (j) => (
                  <JobTime job={j} earlier={insights.jobs.slice(insights.jobs.indexOf(j) + 1)} />
                ),
              },
              {
                key: "cache",
                header: "Cache",
                numeric: true,
                cell: (j) => <HitRate hits={j.cacheHits} misses={j.cacheMisses} />,
              },
              { key: "tests", header: "Tests", shrink: true, hideOnMobile: true, cell: tests },
            ]}
          />
        )
      }
    />
  );
}

function SlowestTargets({
  repository,
  report,
  loading,
}: {
  readonly repository: string;
  readonly report: CiReport | null | undefined;
  readonly loading: boolean;
}) {
  const targets = useMemo(() => {
    const m = new Map<string, { compileMs: number; hits: number; misses: number }>();
    for (const t of report?.builds.flatMap((b) => b.targets) ?? []) {
      const e = m.get(t.name) ?? { compileMs: 0, hits: 0, misses: 0 };
      m.set(t.name, {
        compileMs: e.compileMs + t.compileMs,
        hits: e.hits + t.cacheHits,
        misses: e.misses + t.cacheMisses,
      });
    }
    return [...m]
      .map(([name, t]) => ({ name, ...t }))
      .sort((a, b) => b.compileMs - a.compileMs)
      .slice(0, 6);
  }, [report]);
  const longest = Math.max(1, ...targets.map((t) => t.compileMs));
  return (
    <Card
      title="Slowest targets"
      description={
        report ? (
          <>
            Compile time in the newest job ({jobLabel(report.job)},{" "}
            {report.finishedAt ? dateTime(report.finishedAt) : "unfinished"}). Warmer bars took more
            from the cache.
          </>
        ) : (
          <>
            In{" "}
            <Text as="span" mono size="sm">
              {repository}
            </Text>
            ’s newest job.
          </>
        )
      }
    >
      {loading ? (
        <SkeletonCard rows={4} label="Loading the newest job" />
      ) : targets.length === 0 ? (
        <EmptyState
          title="No build in the newest report"
          description="The newest job uploaded no build log, so there are no targets to rank. Jobs that run xcodebuild build or test report them."
        />
      ) : (
        <RankList
          label="Targets by compile time"
          rows={targets.map((t) => ({
            key: t.name,
            name: t.name,
            sub:
              t.hits + t.misses > 0
                ? `${percent(t.hits, t.hits + t.misses)} from the cache`
                : "no cache counts",
            value: duration(t.compileMs),
            size: t.compileMs / longest,
            share: t.hits + t.misses > 0 ? t.hits / (t.hits + t.misses) : undefined,
          }))}
        />
      )}
    </Card>
  );
}

function Workflow({
  actionRef,
  tenantId,
}: {
  readonly actionRef: string;
  readonly tenantId: string;
}) {
  return (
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
        By default, pushes to each repository’s default branch write to the cache and everything
        else only reads. Change that under <a href={`#/t/${tenantId}/rules`}>Write rules</a>. More
        in the <a href="/docs/">docs</a>.
      </Text>
    </Stack>
  );
}

interface GetStartedProps {
  readonly tenant: Tenant;
  readonly installUrl: string | null;
  readonly workflow: React.ReactNode;
  readonly available: boolean;
  // A build or a CI report arrived: the Action is in a workflow.
  readonly added: boolean;
  readonly fill: FillState;
  // The repository whose CI reported last, for "Fill the cache now".
  readonly repository: string | undefined;
}

const MAC_STEPS = `curl -fsSL ${window.location.origin}/install.sh | sh`;

function GetStarted({
  tenant,
  installUrl,
  workflow,
  available,
  added,
  fill,
  repository,
}: GetStartedProps) {
  const team = useLoad(
    () => call((c) => c.account.team({ params: { tenantId: tenant.id } })),
    [tenant.id],
  );
  // Members cannot read the team page; their Mac step then stays open.
  const macBuilt = team.data?.developers.some((developer) => developer.builds > 0) ?? false;
  return (
    <Card
      title="Get to the first warm build"
      description="Five steps. This list stays until the first CI run that reads the cache, and then says how much faster it was."
    >
      <Steps
        label="Setup"
        steps={[
          {
            title: <>Install the GitHub App on {tenant.login}</>,
            done: tenant.installed,
            body:
              !tenant.installed && installUrl ? (
                <div>
                  <LinkButton size="sm" variant="primary" href={installUrl}>
                    Install on GitHub
                  </LinkButton>
                </div>
              ) : undefined,
          },
          {
            title: "Account approved",
            done: tenant.status === "approved",
            body:
              tenant.status === "approved"
                ? undefined
                : "Set up the workflow meanwhile: until the account is approved, builds run without the cache and nothing fails.",
          },
          {
            title: "Add the Action to a workflow",
            done: added,
            body: added ? undefined : (
              <Stack gap={3}>
                <div>
                  <LinkButton size="sm" variant="primary" href={`#/t/${tenant.id}/setup`}>
                    Set up CI for a repository
                  </LinkButton>
                </div>
                <Text size="sm" tone="muted">
                  Warmbuild reads the repository's workflows and shows the exact change to review
                  and commit. Or add it yourself:
                </Text>
                {workflow}
              </Stack>
            ),
          },
          fillStep({ tenantId: tenant.id, fill, added, available, repository }),
          {
            title: "Build on your Mac with the same cache",
            done: macBuilt,
            body: macBuilt ? undefined : (
              <Stack gap={3}>
                <Text size="sm" tone="muted">
                  Optional. Local Xcode builds read what CI compiled on the default branch. In the
                  repository:
                </Text>
                <CodeBlock name="Terminal" code={MAC_STEPS} />
              </Stack>
            ),
          },
        ]}
      />
    </Card>
  );
}

interface FillStepOptions {
  readonly tenantId: string;
  readonly fill: FillState;
  readonly added: boolean;
  readonly available: boolean;
  readonly repository: string | undefined;
}

const FILL_TITLE = "Push to the default branch";

// The step from the first pull request run (which only reads) to the first run that reads what the
// default branch wrote: waiting for a fill, filled, then the first warm run's figure.
function fillStep({ tenantId, fill, added, available, repository }: FillStepOptions) {
  switch (fill.kind) {
    case "waiting":
      return {
        title: (
          <>
            {FILL_TITLE} {added && <Badge tone="neutral">waiting</Badge>}
          </>
        ),
        body: added ? (
          <FillWaiting tenantId={tenantId} repository={repository} />
        ) : (
          <FillExplained available={available} />
        ),
      };
    case "filled":
      return {
        title: (
          <>
            {FILL_TITLE} <Badge tone="success">filled</Badge>
          </>
        ),
        done: true,
        body: "A run on the default branch wrote the cache. The next pull request reads what it compiled.",
      };
    case "warm":
      break;
  }
  return {
    title: (
      <>
        {FILL_TITLE} <Badge tone="success">{firstWarmBadge(fill)}</Badge>
      </>
    ),
    done: true,
    body: firstWarmText(fill),
  };
}

const firstWarmBadge = (fill: Extract<FillState, { kind: "warm" }>) =>
  fill.speedup?.kind === "compared"
    ? `first warm run: ${savedText(fill.speedup)}`
    : "first warm run";

const firstWarmText = (fill: Extract<FillState, { kind: "warm" }>) => {
  const job = `${jobLabel(fill.job)} (${fill.job.workflow} / ${fill.job.job})`;
  const share = percent(fill.job.cacheHits, fill.job.cacheHits + fill.job.cacheMisses);
  if (fill.speedup?.kind === "compared")
    return `Filled. ${job}: ${comparedText(fill.speedup)}, ${share} from the cache.`;
  return `Filled. ${job} took ${clock(fill.job.wallMs)}, ${share} from the cache. No earlier run of this job compiled without the cache, so there is no before to compare with.`;
};

function FillExplained({ available }: { readonly available: boolean }) {
  return (
    <>
      That job writes the cache. Pull requests and Macs read what it compiled, and each job uploads
      a CI report.
      {!available &&
        " Build statistics are not available on this stage; CI reports still appear under CI report."}
    </>
  );
}

function FillWaiting({
  tenantId,
  repository,
}: {
  readonly tenantId: string;
  readonly repository: string | undefined;
}) {
  return (
    <Stack gap={3}>
      <Text size="sm" tone="muted">
        Waiting for a run on the default branch. Pull requests only read, so until then they find
        the cache empty. Merging the setup pull request starts that run.
      </Text>
      {repository && <FillCache tenantId={tenantId} repository={repository} />}
    </Stack>
  );
}

function Usage({ tenant }: { readonly tenant: Tenant }) {
  return (
    <Card
      title="Quotas"
      description={
        tenant.usageSweptAt
          ? `Updated ${dateTime(tenant.usageSweptAt)}.`
          : "Usage has not been measured yet."
      }
    >
      <Grid min={220} gap={6}>
        <Meter
          label="Storage (written, 14 days)"
          value={tenant.usage.storageBytes}
          max={tenant.quotas.storageBytes}
          format={bytes}
        />
        <Meter
          label="Downloads this month"
          value={tenant.usage.egressBytes}
          max={tenant.quotas.egressBytes}
          format={bytes}
        />
        <Meter
          label="Operations this month"
          value={tenant.usage.ops}
          max={tenant.quotas.ops}
          format={count}
        />
      </Grid>
    </Card>
  );
}
