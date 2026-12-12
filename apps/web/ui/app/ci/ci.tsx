import type { Insights, JobRow } from "@warmbuild/api";
import { useMemo, useState } from "react";
import { EmptyState, Select, Stack, Stat, Stats } from "../../primitives/index.ts";
import { Cacheability } from "./cacheability.tsx";
import { Findings } from "./findings.tsx";
import { hitRate, median } from "./jobs.ts";
import { Latest } from "../ci-latest/ci-latest.tsx";
import { Modules } from "./modules.tsx";
import { TimeSplit } from "./split.tsx";
import { TestCache, TestSelection } from "./test-savings.tsx";
import { Trend } from "./trend.tsx";
import { Crashes } from "../crashes/crashes.tsx";
import { count, duration } from "../format.ts";

const SPLIT_PARTS = [
  "compile",
  "cache",
  "assets",
  "link",
  "scripts",
  "other",
  "tests",
  "waiting",
  "outside",
];

const jobName = (j: JobRow) => `${j.workflow} / ${j.job}`;

const jobNamesByFrequency = (jobs: ReadonlyArray<JobRow>) => {
  const counts = new Map<string, number>();
  for (const j of jobs) counts.set(jobName(j), (counts.get(jobName(j)) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]).map(([name]) => name);
};

const medianSplit = (jobs: ReadonlyArray<JobRow>) => {
  const split: Record<string, number> = {};
  for (const part of SPLIT_PARTS) split[part] = median(jobs.map((j) => j.split[part] ?? 0));
  return split;
};

function NoReports({ filters }: { readonly filters?: React.ReactNode | undefined }) {
  return (
    <Stack gap={6}>
      {filters}
      <EmptyState
        icon="chart"
        level={2}
        title="No CI reports yet"
        description="The Action uploads one when a job that uses it finishes."
      />
    </Stack>
  );
}

function Summary({
  jobs,
  insights,
}: {
  readonly jobs: ReadonlyArray<JobRow>;
  readonly insights: Insights;
}) {
  const saving = insights.findings.reduce((a, f) => a + (f.saveMs ?? 0), 0);
  const hits = jobs.reduce((a, j) => a + j.cacheHits, 0);
  const misses = jobs.reduce((a, j) => a + j.cacheMisses, 0);
  return (
    <Stats label="CI summary">
      <Stat label="Median job" value={duration(median(jobs.map((j) => j.wallMs)))} />
      <Stat label="Jobs reported" value={count(jobs.length)} />
      <Stat
        label="Compilation cache hits"
        tone="warm"
        value={hitRate(hits, misses)}
        sub={`${count(hits)} of ${count(hits + misses)} lookups`}
      />
      <Stat
        label="Findings could save"
        value={saving > 0 ? `~${duration(saving)}` : "–"}
        sub="per build, estimated"
      />
    </Stats>
  );
}

export function CiInsights({
  insights,
  filters,
  tenantId,
}: {
  readonly insights: Insights;
  readonly filters?: React.ReactNode | undefined;
  readonly tenantId?: string | undefined;
}) {
  const jobNames = useMemo(() => jobNamesByFrequency(insights.jobs), [insights]);
  const [job, setJob] = useState("");
  if (insights.jobs.length === 0) return <NoReports filters={filters} />;
  const jobs = job ? insights.jobs.filter((j) => jobName(j) === job) : insights.jobs;
  const split = medianSplit(jobs);
  const total = Object.values(split).reduce((a, b) => a + b, 0);
  return (
    <Stack gap={6}>
      <Stack direction="row" gap={3} align="end" wrap>
        {filters}
        {jobNames.length > 1 && (
          <Select
            width={280}
            label="Job"
            size="sm"
            value={job}
            onChange={(e) => setJob(e.target.value)}
            options={[
              { value: "", label: "All jobs" },
              ...jobNames.map((n) => ({ value: n, label: n })),
            ]}
          />
        )}
      </Stack>
      <Summary jobs={jobs} insights={insights} />
      <TimeSplit split={split} total={total} jobs={jobs.length} />
      <Trend
        jobs={jobs}
        repository={insights.repository}
        shifts={insights.environment?.shifts ?? []}
      />
      {tenantId && insights.crashes && insights.crashes.length > 0 && (
        <Crashes
          groups={insights.crashes}
          repository={insights.repository}
          tenantId={tenantId}
          jobs={insights.jobs.length}
        />
      )}
      <Findings findings={insights.findings} />
      {insights.selection && (
        <TestSelection s={insights.selection} repository={insights.repository} />
      )}
      {insights.testCache && <TestCache t={insights.testCache} />}
      <Cacheability jobs={jobs} latest={insights.latest} />
      {insights.modules && insights.modules.modules.length > 0 && <Modules m={insights.modules} />}
      {insights.latest && <Latest report={insights.latest} />}
    </Stack>
  );
}
