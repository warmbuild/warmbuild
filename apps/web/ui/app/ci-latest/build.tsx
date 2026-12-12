import type { CiReport } from "@warmbuild/api";
import { Badge, Table, Text, Truncate } from "../../primitives/index.ts";
import { count, duration } from "../format.ts";

export type TargetTotals = {
  readonly name: string;
  readonly tasks: number;
  readonly taskMs: number;
  readonly compileMs: number;
  readonly hits: number;
  readonly misses: number;
};

type SlowTask = CiReport["builds"][number]["slowTasks"][number];

const compiledFilesSummary = (item: string) => {
  const files = item
    .replace(/^Compiling\s+/, "")
    .split(/,\s*/)
    .filter(Boolean);
  if (files.length <= 1) return { text: item, full: item };
  return {
    text: `${files[0]} +${files.length - 1} more`,
    full: (
      <>
        {files.length} files:
        <br />
        {files.join(", ")}
      </>
    ),
  };
};

export function TargetsTable({
  targets,
  hasCache,
}: {
  readonly targets: ReadonlyArray<TargetTotals>;
  readonly hasCache: boolean;
}) {
  return (
    <Table
      caption="Targets by compile time"
      rows={targets}
      rowKey={(t) => t.name}
      note={
        hasCache
          ? undefined
          : "No Cache column: this job's build log has no per-target cache counts (the cache was off, or every target compiled outside it)."
      }
      columns={[
        {
          key: "name",
          header: "Target",
          truncate: true,
          cell: (t) => <Truncate text={t.name} />,
        },
        {
          key: "tasks",
          header: "Tasks",
          numeric: true,
          hideOnMobile: true,
          cell: (t) => count(t.tasks),
        },
        {
          key: "task",
          header: "Task time",
          numeric: true,
          hideOnMobile: true,
          cell: (t) => duration(t.taskMs),
        },
        {
          key: "compile",
          header: "Compile",
          numeric: true,
          cell: (t) => duration(t.compileMs),
        },
        {
          key: "cache",
          header: "Cache hits",
          numeric: true,
          hidden: !hasCache,
          cell: (t) =>
            t.hits + t.misses > 0 ? `${count(t.hits)} / ${count(t.hits + t.misses)}` : "–",
        },
      ]}
    />
  );
}

export function SlowTasksTable({ tasks }: { readonly tasks: ReadonlyArray<SlowTask> }) {
  return (
    <Table
      caption="Slowest tasks"
      rows={tasks}
      rowKey={(_, i) => i}
      columns={[
        {
          key: "rule",
          header: "Kind",
          shrink: true,
          cell: (t) => <Badge mono>{t.rule}</Badge>,
        },
        {
          key: "item",
          header: "Item",
          truncate: true,
          cell: (t) => {
            const summary = compiledFilesSummary(t.item);
            return <Truncate text={summary.text} full={summary.full} />;
          },
        },
        {
          key: "target",
          header: "Target",
          shrink: true,
          hideOnMobile: true,
          cell: (t) => (
            <Text as="span" tone="muted" size="sm">
              {t.target}
            </Text>
          ),
        },
        { key: "time", header: "Time", numeric: true, cell: (t) => duration(t.ms) },
      ]}
    />
  );
}
