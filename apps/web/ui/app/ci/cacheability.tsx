import type { CiReport, JobRow } from "@warmbuild/api";
import { groupReasons, jobCacheability } from "@warmbuild/api/ci-report/cacheability";
import { BarChart, Card, Stack, Table, Text, TwoLine } from "../../primitives/index.ts";
import { jobLabel } from "./jobs.ts";
import { count, dateTime, percent } from "../format.ts";

export function Cacheability({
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
