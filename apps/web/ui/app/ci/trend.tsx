import type { JobRow } from "@warmbuild/api";
import { changeText, type EnvironmentShift } from "@warmbuild/api/ci-report/environment";
import { Card, Stack, StackedColumns, Text } from "../../primitives/index.ts";
import { ChartOrTable } from "./chart-or-table.tsx";
import { jobLabel, prOf } from "./jobs.ts";
import { kindsOf, segments } from "./kinds.ts";
import { TrendTable } from "./trend-table.tsx";
import { dateTime, duration, plural } from "../format.ts";

const shiftText = (s: EnvironmentShift) =>
  changeText(s.changes, { xcode: null, hitRate: s.hitRate, before: s.before, testCache: false }) +
  (s.recoveredAfter !== null && s.recoveredAfter > 0
    ? ` The hit rate was back ${plural(s.recoveredAfter, "job")} later.`
    : "");

function TrendChart({
  jobs,
  shifts,
}: {
  readonly jobs: ReadonlyArray<JobRow>;
  readonly shifts: ReadonlyArray<EnvironmentShift>;
}) {
  const ordered = [...jobs].reverse();
  const shiftOf = new Map(shifts.map((s) => [s.jobId, s] as const));
  const max = Math.max(1, ...ordered.map((j) => j.wallMs));
  return (
    <StackedColumns
      label="Job time by kind of work, oldest to newest. The table view lists each job with a link to its run."
      axis={[
        ordered[0] ? dateTime(ordered[0].createdAt) : "",
        `max ${duration(max)}`,
        ordered.at(-1) ? dateTime(ordered.at(-1)!.createdAt) : "",
      ]}
      columns={ordered.map((j) => ({
        key: String(j.id),
        total: j.wallMs,
        segments: segments(j.split),
        label: `${jobLabel(j)}, ${dateTime(j.createdAt)}, ${duration(j.wallMs)}${shiftOf.has(j.id) ? `. ${shiftText(shiftOf.get(j.id)!)}` : ""}`,
        mark: shiftOf.has(j.id),
        tip: (
          <>
            <b>{jobLabel(j)}</b> · {j.job} · {dateTime(j.createdAt)}
            <br />
            {duration(j.wallMs)} ·{" "}
            {kindsOf(j.split)
              .filter((k) => k.ms > 0)
              .map((k) => `${k.label} ${duration(k.ms)}`)
              .join(" · ")}
            {shiftOf.has(j.id) && (
              <>
                <br />
                {shiftText(shiftOf.get(j.id)!)}
              </>
            )}
          </>
        ),
      }))}
    />
  );
}

export function Trend({
  jobs,
  repository,
  shifts,
}: {
  readonly jobs: ReadonlyArray<JobRow>;
  readonly repository: string;
  readonly shifts: ReadonlyArray<EnvironmentShift>;
}) {
  return (
    <Card
      title="Trend"
      description={`Each column is one job, oldest to newest. Hover for its split; the table links each run.${shifts.length ? " A dashed line marks a job that ran on a new Xcode, runner image or Simulator runtime." : ""}`}
    >
      <ChartOrTable
        id="trend"
        chart={<TrendChart jobs={jobs} shifts={shifts} />}
        table={<TrendTable jobs={jobs} repository={repository} />}
      />
      {shifts.length > 0 && (
        <Stack gap={1} as="ul">
          {shifts.slice(0, 5).map((s) => (
            <li key={s.jobId}>
              <Text as="span" size="sm">
                <Text as="span" size="sm" num>
                  {dateTime(s.createdAt)}
                </Text>{" "}
                · {jobLabel({ pr: prOf(s.ref), ref: s.ref })}: {shiftText(s)}
              </Text>
            </li>
          ))}
        </Stack>
      )}
    </Card>
  );
}
