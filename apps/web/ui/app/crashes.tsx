import {
  type CrashGroup,
  frameText,
  headlineFrame,
  meaningfulFrames,
  refLabel,
} from "@warmbuild/api/Crashes";
import {
  Badge,
  Callout,
  Card,
  CodeBlock,
  SkeletonCard,
  Stack,
  Table,
  Text,
  Tooltip,
  Truncate,
  TwoLine,
} from "../primitives/index.ts";
import { call } from "./api.ts";
import { Problem, useLoad } from "./hooks.tsx";
import { count, dateTime, plural } from "./format.ts";

// Crashes during tests: grouped by their top frames on the CI page, and one crash's full
// symbolicated report on its own page.

const repoPath = (repository: string) => repository.split("/").map(encodeURIComponent).join("/");
export const crashHref = (tenantId: string, repository: string, reportId: number, index: number) =>
  `#/t/${encodeURIComponent(tenantId)}/ci/${repoPath(repository)}/crash/${reportId}/${index}`;
const runHref = (repository: string, runId: string, attempt: number) =>
  `https://github.com/${repository}/actions/runs/${runId}${attempt > 1 ? `/attempts/${attempt}` : ""}`;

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
              cell: (g) => {
                const top = headlineFrame(g.frames);
                return (
                  <Tooltip
                    block
                    content={
                      <>
                        {g.reason && (
                          <>
                            {g.reason}
                            <br />
                          </>
                        )}
                        {meaningfulFrames(g.frames)
                          .slice(0, 6)
                          .map((f, i) => (
                            <code key={i} style={{ display: "block" }}>
                              {frameText(f)}
                            </code>
                          ))}
                      </>
                    }
                  >
                    <TwoLine
                      top={
                        <Text as="span" size="sm" weight="medium">
                          {g.process}: {g.exception}
                        </Text>
                      }
                      bottom={top ? frameText(top) : g.reason}
                    />
                  </Tooltip>
                );
              },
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

const SYMBOLICATION: Record<string, string> = {
  full: "The app's frames have file and line.",
  partial: "Some of the app's frames have file and line.",
  names: "The app's frames have names but no file and line.",
  none: "No frame in the app's own code.",
};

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
  const frames = meaningfulFrames(c.frames);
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
          <Table
            caption="Top frames of the crashing thread, below the abort"
            dense
            rows={frames}
            rowKey={(_, i) => i}
            columns={[
              {
                key: "module",
                header: "Module",
                shrink: true,
                cell: (f) =>
                  f.own ? (
                    <Badge tone="accent" mono>
                      {f.module}
                    </Badge>
                  ) : (
                    <Text as="span" size="sm" tone="muted">
                      {f.module}
                    </Text>
                  ),
              },
              {
                key: "symbol",
                header: "Function",
                truncate: true,
                cell: (f) => <Truncate text={f.symbol} mono />,
              },
              {
                key: "where",
                header: "File",
                shrink: true,
                cell: (f) =>
                  f.file ? (
                    <Text as="span" size="sm" mono>
                      {f.file}
                      {f.line !== null ? `:${f.line}` : ""}
                    </Text>
                  ) : (
                    <Text as="span" tone="muted" size="sm">
                      –
                    </Text>
                  ),
              },
            ]}
          />
          <Text size="sm" tone="muted">
            {c.thread} · {SYMBOLICATION[c.symbolication.status]}{" "}
            {c.symbolication.note && `(${c.symbolication.note}) `}
            Symbolicated on the runner in {(c.symbolication.ms / 1000).toFixed(1)} s
            {c.symbolication.dsymutil ? ", with dsymutil" : ""}; from the{" "}
            {c.source === "result bundle" ? "result bundle" : "Mac's DiagnosticReports"}.
          </Text>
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
