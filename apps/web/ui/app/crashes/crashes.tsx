import { type CrashGroup, refLabel } from "@warmbuild/api/ci-report/crashes";
import {
  Badge,
  Callout,
  Card,
  CodeBlock,
  SkeletonCard,
  Stack,
  Table,
  Text,
  Truncate,
} from "../../primitives/index.ts";
import { call } from "../api.ts";
import { CrashFrames, CrashSummary } from "./frames.tsx";
import { crashHref, repoPath, runHref } from "./links.ts";
import { Problem, useLoad } from "../hooks.tsx";
import { count, dateTime, plural } from "../format.ts";

export function Crashes({
  groups,
  repository,
  tenantId,
  jobs,
}: {
  readonly groups: ReadonlyArray<CrashGroup>;
  readonly repository: string;
  readonly tenantId: string;
  readonly jobs: number;
}) {
  return (
    <Card
      title="Crashes"
      description={`Apps and test runners that crashed during tests in the last ${plural(jobs, "job")}, one row per crash: the same exception and top frames in any build. Symbolicated on the runner.`}
      table={
        <Table
          caption="Crashes, newest first"
          rows={groups}
          rowKey={(g) => g.signature}
          columns={[
            {
              key: "crash",
              header: "Crash",
              truncate: true,
              cell: (g) => <CrashSummary group={g} />,
            },
            {
              key: "test",
              header: "Test",
              truncate: true,
              hideOnMobile: true,
              cell: (g) =>
                g.tests[0] ? (
                  <Truncate text={g.tests[0]} full={g.tests.join(", ")} mono />
                ) : (
                  <Text as="span" tone="muted" size="sm">
                    –
                  </Text>
                ),
            },
            {
              key: "jobs",
              header: "Jobs",
              numeric: true,
              cell: (g) => (
                <Stack direction="row" gap={2} align="center" justify="end">
                  {g.jobs > 1 && <Badge tone="warning">repeats</Badge>}
                  <span>{count(g.jobs)}</span>
                </Stack>
              ),
            },
            {
              key: "last",
              header: "Last",
              shrink: true,
              cell: (g) => {
                const o = g.occurrences[0]!;
                return (
                  <a
                    className="link"
                    href={runHref(repository, o.runId, o.runAttempt)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <Text as="span" size="sm" num>
                      {dateTime(o.at)}
                    </Text>{" "}
                    <Text as="span" size="sm" tone="muted">
                      {refLabel(o)}
                    </Text>
                  </a>
                );
              },
            },
            {
              key: "report",
              header: <span className="sr-only">Report</span>,
              shrink: true,
              cell: (g) => (
                <a
                  className="link"
                  href={crashHref(
                    tenantId,
                    repository,
                    g.occurrences[0]!.reportId,
                    g.occurrences[0]!.index,
                  )}
                >
                  Report
                </a>
              ),
            },
          ]}
        />
      }
    />
  );
}

export function CrashPage({
  tenantId,
  repository,
  reportId,
  index,
}: {
  readonly tenantId: string;
  readonly repository: string;
  readonly reportId: number;
  readonly index: number;
}) {
  const crash = useLoad(
    () => call((c) => c.account.crash({ params: { tenantId, reportId, index } })),
    [tenantId, reportId, index],
  );
  const back = (
    <a className="link" href={`#/t/${encodeURIComponent(tenantId)}/ci/${repoPath(repository)}`}>
      ← CI report of {repository}
    </a>
  );
  if (crash.error)
    return (
      <Stack gap={4}>
        {back}
        <Problem error={crash.error} onRetry={crash.reload} />
      </Stack>
    );
  if (!crash.data)
    return (
      <Stack gap={4}>
        {back}
        <SkeletonCard rows={6} label="Loading the crash report" />
      </Stack>
    );
  const { crash: c, job } = crash.data;
  return (
    <Stack gap={6}>
      {back}
      <Card
        title={`${c.process} crashed: ${c.exception}`}
        description={
          <>
            {c.test ? (
              <>
                In <code>{c.test}</code> ·{" "}
              </>
            ) : null}
            {job.workflow} / {job.job} · {refLabel(job)} ·{" "}
            <a
              className="link"
              href={runHref(repository, job.runId, job.runAttempt)}
              target="_blank"
              rel="noreferrer"
            >
              run {job.runId}
            </a>{" "}
            · {dateTime(c.at)}
          </>
        }
      >
        <Stack gap={4}>
          {c.reason && <Callout tone="error">{c.reason}</Callout>}
          <CrashFrames crash={c} />
        </Stack>
      </Card>
      {c.text ? (
        <CodeBlock
          code={c.text}
          name={`${c.process} — full symbolicated report`}
          copyLabel="Copy the report"
        />
      ) : (
        <Callout tone="neutral">
          The full report did not fit the job's CI report; the frames above are its crashing thread.
        </Callout>
      )}
    </Stack>
  );
}
