import type { JobRow } from "@warmbuild/api";
import { Table, Text, Truncate } from "../../primitives/index.ts";
import { hitRate, jobLabel } from "./jobs.ts";
import { dateTime, duration } from "../format.ts";

export function TrendTable({
  jobs,
  repository,
}: {
  readonly jobs: ReadonlyArray<JobRow>;
  readonly repository: string;
}) {
  return (
    <Table
      caption="Jobs, newest first"
      dense
      rows={jobs}
      rowKey={(j) => j.id}
      columns={[
        {
          key: "when",
          header: "When",
          shrink: true,
          cell: (j) => (
            <a
              className="link"
              href={`https://github.com/${repository}/actions/runs/${j.runId}`}
              target="_blank"
              rel="noreferrer"
            >
              <Text as="span" size="sm" num>
                {dateTime(j.createdAt)}
              </Text>
            </a>
          ),
        },
        { key: "ref", header: "Ref", truncate: true, cell: (j) => <Truncate text={jobLabel(j)} /> },
        { key: "time", header: "Time", numeric: true, cell: (j) => duration(j.wallMs) },
        {
          key: "compile",
          header: "Compile",
          numeric: true,
          hideOnMobile: true,
          cell: (j) => duration(j.split.compile ?? 0),
        },
        {
          key: "tests",
          header: "Tests",
          numeric: true,
          hideOnMobile: true,
          cell: (j) => duration(j.split.tests ?? 0),
        },
        {
          key: "waiting",
          header: "Waiting",
          numeric: true,
          hideOnMobile: true,
          cell: (j) => duration(j.split.waiting ?? 0),
        },
        {
          key: "cache",
          header: "Cache hits",
          numeric: true,
          cell: (j) => hitRate(j.cacheHits, j.cacheMisses),
        },
        {
          key: "results",
          header: "Passed / failed / flaky",
          numeric: true,
          hideOnMobile: true,
          cell: (j) => `${j.passed} / ${j.failed} / ${j.flaky}`,
        },
      ]}
    />
  );
}
