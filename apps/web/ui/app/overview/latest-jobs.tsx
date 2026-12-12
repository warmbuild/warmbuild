import type { Insights, JobRow } from "@warmbuild/api";
import { changeText, clock, speedupOf } from "@warmbuild/api/speedup";
import {
  Badge,
  Card,
  HitRate,
  LinkButton,
  SkeletonCard,
  Table,
  Text,
  TwoLine,
} from "../../primitives/index.ts";
import { jobLabel } from "../ci/jobs.ts";
import { ago, count, duration } from "../format.ts";
import { Problem } from "../hooks.tsx";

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

const SHOWN_JOBS = 6;

export function LatestJobs({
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
