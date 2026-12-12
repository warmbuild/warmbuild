import type { CiReport } from "@warmbuild/api";
import { useMemo } from "react";
import { Card, EmptyState, RankList, SkeletonCard, Text } from "../../primitives/index.ts";
import { jobLabel } from "../ci/jobs.ts";
import { dateTime, duration, percent } from "../format.ts";

const SHOWN_TARGETS = 6;

export function SlowestTargets({
  repository,
  report,
  loading,
}: {
  readonly repository: string;
  readonly report: CiReport | null | undefined;
  readonly loading: boolean;
}) {
  const targets = useMemo(() => {
    const m = new Map<string, { compileMs: number; hits: number; misses: number }>();
    for (const t of report?.builds.flatMap((b) => b.targets) ?? []) {
      const e = m.get(t.name) ?? { compileMs: 0, hits: 0, misses: 0 };
      m.set(t.name, {
        compileMs: e.compileMs + t.compileMs,
        hits: e.hits + t.cacheHits,
        misses: e.misses + t.cacheMisses,
      });
    }
    return [...m]
      .map(([name, t]) => ({ name, ...t }))
      .sort((a, b) => b.compileMs - a.compileMs)
      .slice(0, SHOWN_TARGETS);
  }, [report]);
  const longest = Math.max(1, ...targets.map((t) => t.compileMs));
  return (
    <Card
      title="Slowest targets"
      description={
        report ? (
          <>
            Compile time in the newest job ({jobLabel(report.job)},{" "}
            {report.finishedAt ? dateTime(report.finishedAt) : "unfinished"}). Warmer bars took more
            from the cache.
          </>
        ) : (
          <>
            In{" "}
            <Text as="span" mono size="sm">
              {repository}
            </Text>
            ’s newest job.
          </>
        )
      }
    >
      {loading ? (
        <SkeletonCard rows={4} label="Loading the newest job" />
      ) : targets.length === 0 ? (
        <EmptyState
          title="No build in the newest report"
          description="The newest job uploaded no build log, so there are no targets to rank. Jobs that run xcodebuild build or test report them."
        />
      ) : (
        <RankList
          label="Targets by compile time"
          rows={targets.map((t) => ({
            key: t.name,
            name: t.name,
            sub:
              t.hits + t.misses > 0
                ? `${percent(t.hits, t.hits + t.misses)} from the cache`
                : "no cache counts",
            value: duration(t.compileMs),
            size: t.compileMs / longest,
            share: t.hits + t.misses > 0 ? t.hits / (t.hits + t.misses) : undefined,
          }))}
        />
      )}
    </Card>
  );
}
