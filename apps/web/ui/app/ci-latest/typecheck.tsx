import type { CiReport } from "@warmbuild/api";
import type { TypecheckEntry } from "@warmbuild/api/ci-report/typecheck";
import { Badge, Table, Text, TwoLine } from "../../primitives/index.ts";
import { duration } from "../format.ts";

export function TypecheckTable({
  entries,
  report,
}: {
  readonly entries: ReadonlyArray<TypecheckEntry>;
  readonly report: CiReport;
}) {
  return (
    <Table
      caption="Slowest type-checking"
      rows={entries}
      rowKey={(e) => `${e.file}:${e.line}:${e.column}:${e.kind}`}
      note={
        report.typecheck?.targets.length
          ? `Timed in ${report.typecheck.targets.join(", ")}, the targets this pull request changes, from ${report.typecheck.thresholdMs} ms.`
          : "Only type-check failures: timing runs in pull requests, in the targets they change."
      }
      columns={[
        {
          key: "where",
          header: "Where",
          truncate: true,
          cell: (e) => (
            <TwoLine
              top={<Text as="span" mono size="sm">{`${e.file.split("/").pop()}:${e.line}`}</Text>}
              bottom={
                e.kind === "expression"
                  ? "expression"
                  : e.kind === "error"
                    ? "the compiler gave up"
                    : e.name
              }
            />
          ),
        },
        {
          key: "target",
          header: "Target",
          shrink: true,
          hideOnMobile: true,
          cell: (e) => (
            <Text as="span" tone="muted" size="sm">
              {e.target}
            </Text>
          ),
        },
        {
          key: "status",
          header: "Code",
          shrink: true,
          cell: (e) =>
            e.kind === "error" ? (
              <Badge tone="error" dot>
                Failed
              </Badge>
            ) : e.added ? (
              <Badge tone="accent">New</Badge>
            ) : e.changed ? (
              <Badge tone="warning">Changed</Badge>
            ) : (
              <Text as="span" tone="muted" size="sm">
                –
              </Text>
            ),
        },
        {
          key: "time",
          header: "Time",
          numeric: true,
          cell: (e) => (e.kind === "error" ? "–" : duration(e.ms)),
        },
      ]}
    />
  );
}
