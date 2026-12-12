import type {
  CiReport,
  FindingView,
  Insights,
  JobRow,
  SelectionView,
  TestCacheView,
} from "@warmbuild/api";
import { entriesOf } from "@warmbuild/api/Typecheck";
import { partFolders, type ModulesView } from "@warmbuild/api/Modules";
import { changeText, type EnvironmentShift } from "@warmbuild/api/Environment";
import { groupReasons, jobCacheability } from "@warmbuild/api/Cacheability";
import { useMemo, useState } from "react";
import {
  BarChart,
  Badge,
  Card,
  CopyButton,
  EmptyState,
  LegendName,
  Select,
  SplitBar,
  Stack,
  StackedColumns,
  Stat,
  Stats,
  Table,
  TabPanel,
  Tabs,
  Text,
  Tooltip,
  Truncate,
  TwoLine,
} from "../primitives/index.ts";
import { Crashes } from "./crashes.tsx";
import { count, dateTime, duration, percent, plural } from "./format.ts";

// The CI page: where a repository's CI minutes go, the trend over its jobs, and what to fix.

// The chart's kinds of time, in the order of the categorical palette; the rest folds into Other.
const KINDS = [
  {
    key: "compile",
    label: "Compile",
    parts: ["compile"],
    hint: "Swift and C compilation, module builds",
  },
  {
    key: "cache",
    label: "Cache",
    parts: ["cache"],
    hint: "Replaying results from the compilation cache",
  },
  {
    key: "assets",
    label: "Asset catalogs",
    parts: ["assets"],
    hint: "Asset catalogs, storyboards, icons",
  },
  { key: "link", label: "Link", parts: ["link"], hint: "Linking, dSYMs, copying Swift libraries" },
  { key: "tests", label: "Tests", parts: ["tests"], hint: "From the first test to the last" },
  {
    key: "waiting",
    label: "Waiting",
    parts: ["waiting"],
    hint: "Simulator boot and launch before the tests, teardown after",
  },
  {
    key: "other",
    label: "Other",
    parts: ["scripts", "other", "outside"],
    hint: "Build planning, scripts, other tasks, job steps outside Xcode",
  },
] as const;

const kindsOf = (split: Readonly<Record<string, number>>) =>
  KINDS.map((k) => ({ ...k, ms: k.parts.reduce((a, p) => a + (split[p] ?? 0), 0) }));
const segments = (split: Readonly<Record<string, number>>) =>
  kindsOf(split).map((k) => ({ key: k.key, value: k.ms, label: `${k.label}: ${duration(k.ms)}` }));

export const jobLabel = (j: { pr: number | null; ref: string }) =>
  j.pr !== null ? `PR #${j.pr}` : j.ref.replace(/^refs\/heads\//, "");
const hitRate = (hits: number, misses: number) => percent(hits, hits + misses);

const median = (xs: ReadonlyArray<number>) => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/** A chart with its table view one click away. */
function ChartOrTable({
  id,
  chart,
  table,
}: {
  readonly id: string;
  readonly chart: React.ReactNode;
  readonly table: React.ReactNode;
}) {
  const [view, setView] = useState("chart");
  return (
    <Stack gap={3}>
      <Tabs
        label="View"
        idBase={id}
        size="sm"
        value={view}
        onChange={setView}
        items={[
          { id: "chart", label: "Chart" },
          { id: "table", label: "Table" },
        ]}
      />
      <TabPanel idBase={id} id={view}>
        {view === "chart" ? chart : table}
      </TabPanel>
    </Stack>
  );
}

function Split({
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

const prOf = (ref: string) => {
  const m = /^refs\/pull\/(\d+)\//.exec(ref);
  return m ? Number(m[1]) : null;
};

// What changed in a job's environment, and what it did to the cache, in a sentence or two.
const shiftText = (s: EnvironmentShift) =>
  changeText(s.changes, { xcode: null, hitRate: s.hitRate, before: s.before, testCache: false }) +
  (s.recoveredAfter !== null && s.recoveredAfter > 0
    ? ` The hit rate was back ${plural(s.recoveredAfter, "job")} later.`
    : "");

function Trend({
  jobs,
  repository,
  shifts,
}: {
  readonly jobs: ReadonlyArray<JobRow>;
  readonly repository: string;
  readonly shifts: ReadonlyArray<EnvironmentShift>;
}) {
  const ordered = [...jobs].reverse();
  const shiftOf = new Map(shifts.map((s) => [s.jobId, s] as const));
  const max = Math.max(1, ...ordered.map((j) => j.wallMs));
  const chart = (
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
  const table = (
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
  return (
    <Card
      title="Trend"
      description={`Each column is one job, oldest to newest. Hover for its split; the table links each run.${shifts.length ? " A dashed line marks a job that ran on a new Xcode, runner image or Simulator runtime." : ""}`}
    >
      <ChartOrTable id="trend" chart={chart} table={table} />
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

function Finding({ f }: { readonly f: FindingView }) {
  return (
    <Stack gap={2} as="article">
      <Stack direction="row" gap={3} align="baseline" justify="between" wrap>
        <Text as="h3" size="md" weight="semibold">
          {f.title}
        </Text>
        {f.saveMs !== null && f.saveMs > 0 && (
          <Badge tone="accent">~{duration(f.saveMs)} per build</Badge>
        )}
      </Stack>
      <Text tone="muted">{f.detail}</Text>
      <Text>
        <Text as="span" weight="medium">
          Fix:{" "}
        </Text>
        {f.fix}
      </Text>
      {f.items.length > 0 && (
        <Card flush>
          <Table
            caption={f.title}
            dense
            rows={f.items}
            rowKey={(i) => i.name}
            columns={[
              {
                key: "name",
                header: "Item",
                truncate: true,
                cell: (i) => <Truncate text={i.name} mono />,
              },
              { key: "value", header: "Value", numeric: true, cell: (i) => i.value },
            ]}
          />
        </Card>
      )}
    </Stack>
  );
}

function Findings({ findings }: { readonly findings: ReadonlyArray<FindingView> }) {
  return (
    <Card
      title="Findings"
      description="From the recent jobs of every workflow in this repository, biggest saving first. Each estimate says what it assumes."
    >
      {findings.length === 0 ? (
        <EmptyState
          title="Nothing stands out yet"
          description="Findings appear when a pattern repeats across jobs."
        />
      ) : (
        <Stack gap={5} divided>
          {findings.map((f) => (
            <Finding key={f.kind} f={f} />
          ))}
        </Stack>
      )}
    </Card>
  );
}

function TestSelection({
  s,
  repository,
}: {
  readonly s: SelectionView;
  readonly repository: string;
}) {
  return (
    <Card
      title="Test selection"
      description="Pull requests run the tests their change can reach; the default branch runs everything. A miss is a default-branch failure in a test that a merged pull request skipped."
    >
      <Stack gap={4}>
        <Stats label="Test selection">
          <Stat label="Pull-request jobs" value={count(s.jobs)} />
          <Stat
            label="Median tests run"
            value={
              s.ranAll === s.jobs ? "all" : `${count(s.medianSelected)} of ${count(s.medianTotal)}`
            }
            sub={s.ranAll === s.jobs ? undefined : percent(s.medianShare, 1)}
          />
          <Stat
            label="Test time saved"
            value={s.savedMs > 0 ? `~${duration(s.savedMs)}` : "–"}
            sub={`~${duration(s.savedMsPerJob)} per job`}
          />
          <Stat
            label="Misses"
            value={`${s.misses.length} of ${s.checkedFailures}`}
            sub="default-branch failures checked"
          />
        </Stats>
        <Text size="sm" tone="muted">
          {s.ranAll} of {s.jobs} jobs ran everything (a manifest, a resource or many files changed).
          Saved time is estimated from jobs that ran everything.
        </Text>
        {s.misses.length > 0 && (
          <Card flush>
            <Table
              caption="Misses"
              rows={s.misses}
              rowKey={(m) => `${m.test}-${m.pr}-${m.runId}`}
              columns={[
                {
                  key: "test",
                  header: "Failed test",
                  truncate: true,
                  cell: (m) => <Truncate text={m.test} mono />,
                },
                {
                  key: "pr",
                  header: "Skipped by",
                  shrink: true,
                  cell: (m) => (
                    <a className="link" href={`https://github.com/${repository}/pull/${m.pr}`}>
                      #{m.pr}
                    </a>
                  ),
                },
                {
                  key: "on",
                  header: "Failed on",
                  shrink: true,
                  cell: (m) => (
                    <a
                      className="link"
                      href={`https://github.com/${repository}/actions/runs/${m.runId}`}
                    >
                      <Text as="span" mono size="sm">
                        {m.sha.slice(0, 7)}
                      </Text>
                    </a>
                  ),
                },
              ]}
            />
          </Card>
        )}
      </Stack>
    </Card>
  );
}

function TestCache({ t }: { readonly t: TestCacheView }) {
  return (
    <Card
      title="Test cache"
      description="A test target whose built products, destination and Xcode match an earlier passing run is not run again; the job reports that run's result. Counted apart from test selection."
    >
      <Stack gap={4}>
        <Stats label="Test cache">
          <Stat label="Jobs" value={count(t.jobs)} sub={`${count(t.nothingRan)} ran no tests`} />
          <Stat
            label="Targets reused"
            value={`${count(t.reusedTargets)} of ${count(t.reusedTargets + t.ranTargets)}`}
          />
          <Stat
            label="Test time saved"
            value={t.savedMs > 0 ? duration(t.savedMs) : "–"}
            sub={`${duration(t.savedMsPerJob)} per job (median)`}
          />
        </Stats>
        <Text size="sm" tone="muted">
          Saved time is what the reused targets took when they passed. Simulator boots the job
          skipped are not counted.
        </Text>
      </Stack>
    </Card>
  );
}

// Compile tasks that could not use the cache: the share per job, and why in the newest one.
function Cacheability({
  jobs,
  latest,
}: {
  readonly jobs: ReadonlyArray<JobRow>;
  readonly latest: CiReport | null;
}) {
  const counted = [...jobs]
    .reverse()
    .filter((j) => j.cacheable != null && j.uncacheable != null && j.cacheable + j.uncacheable > 0);
  const job = latest ? jobCacheability(latest.builds) : null;
  if (counted.length === 0 || !job) return null;
  const share = (j: JobRow) => j.uncacheable! / (j.cacheable! + j.uncacheable!);
  if (!counted.some((j) => j.uncacheable! > 0)) return null;
  const groups = groupReasons(job.reasons);
  const total = job.cacheable + job.uncacheable;
  return (
    <Card
      title="Cacheability"
      description="Compile tasks that ran without the compilation cache, per job (oldest to newest), and the reasons Xcode gave in the newest job."
    >
      <Stack gap={4}>
        <BarChart
          label="Share of compile tasks that could not use the cache, per job, oldest to newest."
          axis={[
            dateTime(counted[0]!.createdAt),
            `max ${percent(Math.max(...counted.map(share)), 1)}`,
            dateTime(counted.at(-1)!.createdAt),
          ]}
          bars={counted.map((j) => ({
            key: String(j.id),
            value: share(j),
            tip: (
              <>
                <b>{jobLabel(j)}</b> · {dateTime(j.createdAt)}
                <br />
                {count(j.uncacheable!)} of {count(j.cacheable! + j.uncacheable!)} compile tasks
                without the cache ({percent(j.uncacheable!, j.cacheable! + j.uncacheable!)})
              </>
            ),
          }))}
        />
        <Text tone="muted" size="sm">
          Newest job: {count(job.uncacheable)} of {count(total)} compile tasks (
          {percent(job.uncacheable, total)}) ran without the cache.
        </Text>
        {groups.length > 0 && (
          <Table
            caption="Why, in the newest job"
            dense
            rows={groups}
            rowKey={(g) => g.what}
            columns={[
              {
                key: "what",
                header: "Setting or flag",
                truncate: true,
                cell: (g) => (
                  <TwoLine
                    top={
                      <Text as="span" weight="medium" mono>
                        {g.what}
                      </Text>
                    }
                    bottom={
                      g.targets.filter(Boolean).slice(0, 4).join(", ") +
                      (g.targets.length > 4 ? ` and ${g.targets.length - 4} more` : "")
                    }
                  />
                ),
              },
              { key: "tasks", header: "Tasks", numeric: true, cell: (g) => count(g.tasks) },
              {
                key: "fix",
                header: "Fix",
                hideOnMobile: true,
                cell: (g) => (
                  <Text as="span" size="sm">
                    {g.fix}
                  </Text>
                ),
              },
            ]}
          />
        )}
      </Stack>
    </Card>
  );
}

function Modules({ m }: { readonly m: ModulesView }) {
  const rows = m.modules.slice(0, 8);
  return (
    <Card
      title="Modules"
      description="Which targets recompile most, from the build logs: a change to any file of a module recompiles all of it, and the targets that depend on it with it."
    >
      <Stack gap={4}>
        <Table
          caption="Targets by compile time spent on misses"
          rows={rows}
          rowKey={(r) => r.target}
          columns={[
            {
              key: "target",
              header: "Target",
              truncate: true,
              cell: (r) => (
                <TwoLine
                  top={
                    <Text as="span" weight="medium">
                      {r.target}
                    </Text>
                  }
                  bottom={
                    r.pulls.length
                      ? `with ${r.pulls
                          .slice(0, 3)
                          .map((p) => p.target)
                          .join(", ")}`
                      : ""
                  }
                />
              ),
            },
            {
              key: "miss",
              header: "Missed in",
              numeric: true,
              cell: (r) => `${count(r.missJobs)} of ${count(r.jobs)} jobs`,
            },
            {
              key: "prs",
              header: "PRs",
              numeric: true,
              hideOnMobile: true,
              cell: (r) => count(r.prs),
            },
            {
              key: "per",
              header: "Per miss",
              numeric: true,
              hideOnMobile: true,
              cell: (r) => duration(r.compileMs),
            },
            { key: "total", header: "Total", numeric: true, cell: (r) => duration(r.totalMs) },
          ]}
        />
        {m.advice.map((a) => (
          <Stack key={a.target} gap={2}>
            <Text as="h3" size="md" weight="semibold">
              Where {a.target} could split
            </Text>
            <Text tone="muted" size="sm">
              {count(a.fileCount)} files, {count(a.lines)} lines; {count(a.touched)} of{" "}
              {count(a.changes)} pull requests changed it. Each part below needs nothing else from{" "}
              {a.target}.
            </Text>
            <Table
              caption={`Parts of ${a.target} that could move into a package`}
              dense
              rows={a.splits}
              rowKey={(x) => x.folder}
              columns={[
                {
                  key: "part",
                  header: "Part",
                  truncate: true,
                  cell: (x) => (
                    <Tooltip content={<code>{x.files.join("\n")}</code>} block>
                      <TwoLine
                        top={
                          <Text as="span" mono size="sm">
                            {x.folder}
                          </Text>
                        }
                        bottom={partFolders(a.root, x.files)
                          .slice(0, 4)
                          .map((f) => `${f.folder} (${f.files})`)
                          .join(", ")}
                      />
                    </Tooltip>
                  ),
                },
                {
                  key: "files",
                  header: "Files",
                  numeric: true,
                  hideOnMobile: true,
                  cell: (x) => count(x.fileCount),
                },
                {
                  key: "spared",
                  header: "PRs spared",
                  numeric: true,
                  cell: (x) => percent(x.spared, a.touched),
                },
                {
                  key: "save",
                  header: "Saves",
                  numeric: true,
                  cell: (x) => (a.compileMs !== null ? `~${duration(x.saveMs)}` : "–"),
                },
              ]}
            />
          </Stack>
        ))}
      </Stack>
    </Card>
  );
}

// "Compiling A.swift, B.swift, C.swift" → first file plus a count; the tooltip lists them all.
const taskItem = (item: string) => {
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

// "Target/Suite/test" → the test name on top, Target/Suite muted under it.
const splitTestId = (id: string) => {
  const i = id.lastIndexOf("/");
  return i < 0 ? { name: id, suite: "" } : { name: id.slice(i + 1), suite: id.slice(0, i) };
};

function Latest({ report }: { readonly report: CiReport }) {
  const targets = useMemo(() => {
    const m = new Map<
      string,
      { tasks: number; taskMs: number; compileMs: number; hits: number; misses: number }
    >();
    for (const t of report.builds.flatMap((b) => b.targets)) {
      const e = m.get(t.name) ?? { tasks: 0, taskMs: 0, compileMs: 0, hits: 0, misses: 0 };
      m.set(t.name, {
        tasks: e.tasks + t.tasks,
        taskMs: e.taskMs + t.taskMs,
        compileMs: e.compileMs + t.compileMs,
        hits: e.hits + t.cacheHits,
        misses: e.misses + t.cacheMisses,
      });
    }
    return [...m]
      .map(([name, t]) => ({ name, ...t }))
      .sort((a, b) => b.compileMs - a.compileMs)
      .slice(0, 15);
  }, [report]);
  const tasks = report.builds
    .flatMap((b) => b.slowTasks)
    .sort((a, b) => b.ms - a.ms)
    .slice(0, 15);
  const tests = report.tests
    .flatMap((t) => t.cases)
    .sort((a, b) => b.ms - a.ms)
    .slice(0, 15);
  const typecheck = useMemo(
    () =>
      entriesOf(report)
        .sort((a, b) => (a.kind === "error" ? 0 : 1) - (b.kind === "error" ? 0 : 1) || b.ms - a.ms)
        .slice(0, 20),
    [report],
  );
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
            {tab === "targets" && (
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
                      t.hits + t.misses > 0
                        ? `${count(t.hits)} / ${count(t.hits + t.misses)}`
                        : "–",
                  },
                ]}
              />
            )}
            {tab === "tasks" && (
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
                      const it = taskItem(t.item);
                      return <Truncate text={it.text} full={it.full} />;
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
            )}
            {tab === "typecheck" && (
              <Table
                caption="Slowest type-checking"
                rows={typecheck}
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
                        top={
                          <Text
                            as="span"
                            mono
                            size="sm"
                          >{`${e.file.split("/").pop()}:${e.line}`}</Text>
                        }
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
            )}
            {tab === "tests" && (
              <Table
                caption="Slowest tests"
                rows={tests}
                rowKey={(t) => t.id}
                columns={[
                  {
                    key: "id",
                    header: "Test",
                    truncate: true,
                    cell: (t) => {
                      const { name, suite } = splitTestId(t.id);
                      return (
                        <Tooltip content={<code>{t.id}</code>} block>
                          <TwoLine
                            top={
                              <Text as="span" mono size="sm">
                                {name}
                              </Text>
                            }
                            bottom={suite}
                          />
                        </Tooltip>
                      );
                    },
                  },
                  {
                    key: "result",
                    header: "Result",
                    shrink: true,
                    cell: (t) =>
                      t.failures > 0 ? (
                        <Badge tone={t.result === "Passed" ? "warning" : "error"} dot>
                          {t.result === "Passed" ? "Flaky" : "Failed"}
                        </Badge>
                      ) : (
                        <Badge tone="success" dot>
                          Passed
                        </Badge>
                      ),
                  },
                  { key: "time", header: "Time", numeric: true, cell: (t) => duration(t.ms) },
                  {
                    key: "copy",
                    header: <span className="sr-only">Copy id</span>,
                    shrink: true,
                    cell: (t) => <CopyButton text={t.id} label={`Copy ${t.id}`} />,
                  },
                ]}
              />
            )}
          </TabPanel>
        </>
      }
    />
  );
}

/** `filters` (the repository picker) shares a row with the job picker. */
export function CiInsights({
  insights,
  filters,
  tenantId,
}: {
  readonly insights: Insights;
  readonly filters?: React.ReactNode | undefined;
  readonly tenantId?: string | undefined;
}) {
  const jobNames = useMemo(() => {
    const counts = new Map<string, number>();
    for (const j of insights.jobs)
      counts.set(`${j.workflow} / ${j.job}`, (counts.get(`${j.workflow} / ${j.job}`) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1]).map(([n]) => n);
  }, [insights]);
  const [job, setJob] = useState("");
  if (insights.jobs.length === 0) {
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
  const jobs = job
    ? insights.jobs.filter((j) => `${j.workflow} / ${j.job}` === job)
    : insights.jobs;
  const split: Record<string, number> = {};
  for (const k of [
    "compile",
    "cache",
    "assets",
    "link",
    "scripts",
    "other",
    "tests",
    "waiting",
    "outside",
  ])
    split[k] = median(jobs.map((j) => j.split[k] ?? 0));
  const total = Object.values(split).reduce((a, b) => a + b, 0);
  const saving = insights.findings.reduce((a, f) => a + (f.saveMs ?? 0), 0);
  const hits = jobs.reduce((a, j) => a + j.cacheHits, 0);
  const misses = jobs.reduce((a, j) => a + j.cacheMisses, 0);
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
      <Split split={split} total={total} jobs={jobs.length} />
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
