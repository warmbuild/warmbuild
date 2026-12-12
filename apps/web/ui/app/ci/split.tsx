import { Card, LegendName, SplitBar, Table, Truncate } from "../../primitives/index.ts";
import { kindsOf, segments } from "./kinds.ts";
import { duration, percent, plural } from "../format.ts";

export function TimeSplit({
  split,
  total,
  jobs,
}: {
  readonly split: Readonly<Record<string, number>>;
  readonly total: number;
  readonly jobs: number;
}) {
  const kinds = kindsOf(split);
  return (
    <Card
      title="Where the minutes go"
      description={`Median per job over the last ${plural(jobs, "job")}. Build time that several kinds of work share is split between them.`}
      table={
        <Table
          caption="Median job time by kind of work"
          dense
          rows={kinds}
          rowKey={(k) => k.key}
          columns={[
            {
              key: "kind",
              header: "Kind",
              shrink: true,
              cell: (k) => <LegendName k={k.key}>{k.label}</LegendName>,
            },
            {
              key: "hint",
              header: "Includes",
              truncate: true,
              hideOnMobile: true,
              cell: (k) => <Truncate text={k.hint} />,
            },
            { key: "time", header: "Time", numeric: true, cell: (k) => duration(k.ms) },
            { key: "share", header: "Share", numeric: true, cell: (k) => percent(k.ms, total) },
          ]}
        />
      }
    >
      <SplitBar label="Median job time by kind of work" segments={segments(split)} />
    </Card>
  );
}
