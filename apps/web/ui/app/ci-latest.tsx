import type { CiReport } from "@warmbuild/api";
import { entriesOf } from "@warmbuild/api/typecheck";
import { useMemo, useState } from "react";
import { Card, TabPanel, Tabs } from "../primitives/index.ts";
import { jobLabel } from "./ci-jobs.ts";
import { SlowTasksTable, TargetsTable, type TargetTotals } from "./ci-latest-build.tsx";
import { SlowTestsTable } from "./ci-latest-tests.tsx";
import { TypecheckTable } from "./ci-latest-typecheck.tsx";
import { plural } from "./format.ts";

const MAX_ROWS = 15;
const MAX_TYPECHECK_ROWS = 20;

const targetTotals = (report: CiReport): Array<TargetTotals> => {
  const byName = new Map<
    string,
    { tasks: number; taskMs: number; compileMs: number; hits: number; misses: number }
  >();
  for (const target of report.builds.flatMap((b) => b.targets)) {
    const sum = byName.get(target.name) ?? {
      tasks: 0,
      taskMs: 0,
      compileMs: 0,
      hits: 0,
      misses: 0,
    };
    byName.set(target.name, {
      tasks: sum.tasks + target.tasks,
      taskMs: sum.taskMs + target.taskMs,
      compileMs: sum.compileMs + target.compileMs,
      hits: sum.hits + target.cacheHits,
      misses: sum.misses + target.cacheMisses,
    });
  }
  return [...byName]
    .map(([name, totals]) => ({ name, ...totals }))
    .sort((a, b) => b.compileMs - a.compileMs)
    .slice(0, MAX_ROWS);
};

const slowestTasks = (report: CiReport) =>
  report.builds
    .flatMap((b) => b.slowTasks)
    .sort((a, b) => b.ms - a.ms)
    .slice(0, MAX_ROWS);

const slowestTests = (report: CiReport) =>
  report.tests
    .flatMap((t) => t.cases)
    .sort((a, b) => b.ms - a.ms)
    .slice(0, MAX_ROWS);

const errorsFirst = (kind: string) => (kind === "error" ? 0 : 1);

const slowestTypecheck = (report: CiReport) =>
  entriesOf(report)
    .sort((a, b) => errorsFirst(a.kind) - errorsFirst(b.kind) || b.ms - a.ms)
    .slice(0, MAX_TYPECHECK_ROWS);

export function Latest({ report }: { readonly report: CiReport }) {
  const targets = useMemo(() => targetTotals(report), [report]);
  const tasks = slowestTasks(report);
  const tests = slowestTests(report);
  const typecheck = useMemo(() => slowestTypecheck(report), [report]);
  const hasCache = targets.some((t) => t.hits + t.misses > 0);
  const [tab, setTab] = useState("targets");
  const items = [
    { id: "targets", label: "Targets", count: targets.length },
    { id: "tasks", label: "Slowest tasks", count: tasks.length },
    ...(tests.length > 0 ? [{ id: "tests", label: "Slowest tests", count: tests.length }] : []),
    ...(typecheck.length > 0
      ? [{ id: "typecheck", label: "Type-checking", count: typecheck.length }]
      : []),
  ];
  const j = report.job;
  return (
    <Card
      title="Latest job"
      description={
        <>
          {j.workflow} / {j.job} · {jobLabel(j)} · {j.xcode || "Xcode version unknown"}
          {report.problems.length > 0 &&
            ` · ${plural(report.problems.length, "file")} could not be read`}
        </>
      }
      table={
        <>
          <Tabs
            label="Latest job"
            idBase="latest"
            value={tab}
            onChange={setTab}
            items={items}
            inset
          />
          <TabPanel idBase="latest" id={tab}>
            {tab === "targets" && <TargetsTable targets={targets} hasCache={hasCache} />}
            {tab === "tasks" && <SlowTasksTable tasks={tasks} />}
            {tab === "typecheck" && <TypecheckTable entries={typecheck} report={report} />}
            {tab === "tests" && <SlowTestsTable tests={tests} />}
          </TabPanel>
        </>
      }
    />
  );
}
