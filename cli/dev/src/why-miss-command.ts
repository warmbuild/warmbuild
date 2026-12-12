import type { StoredCiReport } from "@warmbuild/api";
import { Console, Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { Transport } from "@warmbuild/cas/transport";
import { missingTargets, targetHistory } from "./analytics.ts";
import { formatTargetHistory } from "./analytics-jobs-text.ts";
import { jsonFlag, print, repoFlag, resolveRepo, urlFlag, withTransport } from "./analytics-api.ts";

const CANDIDATES_NAMED = 5;
const MAX_COMPARED_JOBS = 50;
const REPORT_CONCURRENCY = 4;

const candidatesOf = (reports: ReadonlyArray<StoredCiReport>) => {
  const newest = [...reports].sort((a, b) => b.createdAt - a.createdAt)[0];
  if (!newest) return [];
  return missingTargets(newest, CANDIDATES_NAMED).map((target) => ({
    name: target.name,
    hits: target.cacheHits,
    misses: target.cacheMisses,
    compileMs: target.compileMs,
  }));
};

type Candidate = ReturnType<typeof candidatesOf>[number];

const announcePick = (target: string, candidates: ReadonlyArray<Candidate>) => {
  const others = candidates.slice(1).map((candidate) => candidate.name);
  const then = others.length > 0 ? ` (then ${others.join(", ")})` : "";
  return Console.error(
    `warmbuild: no target given; ${target} missed the most compile time in the newest job${then}`,
  );
};

const printNoMisses = (asJson: boolean, repository: string) => {
  const none = { target: null, jobs: [], lastFullHit: null, changed: [], candidates: [] };
  return print(asJson, none, () => [
    `${repository}: the newest CI job had no cache misses; name a target to see its history`,
  ]);
};

interface WhyMissFlags {
  readonly target: Option.Option<string>;
  readonly repo: Option.Option<string>;
  readonly jobs: number;
  readonly json: boolean;
}

const whyMiss = (options: WhyMissFlags) =>
  Effect.gen(function* () {
    const transport = yield* Transport;
    const repository = yield* resolveRepo(options.repo);
    const jobs = Math.min(MAX_COMPARED_JOBS, Math.max(1, options.jobs));
    const insights = yield* transport.insights(repository, jobs);
    const reports = yield* Effect.forEach(insights.jobs, (job) => transport.ciReportById(job.id), {
      concurrency: REPORT_CONCURRENCY,
    });
    const candidates = candidatesOf(reports);
    const target = Option.getOrUndefined(options.target) ?? candidates[0]?.name;
    if (target === undefined) {
      return yield* printNoMisses(options.json, insights.repository);
    }
    if (Option.isNone(options.target)) yield* announcePick(target, candidates);
    const history = { ...targetHistory(target, reports), candidates };
    yield* print(options.json, history, () => formatTargetHistory(history, insights.repository));
  });

export const whyMissCommand = Command.make(
  "why-miss",
  {
    target: Argument.String("target").pipe(
      Argument.withDescription(
        "A build target as warmbuild report lists it (default: the newest job's target whose " +
          "misses cost the most compile time)",
      ),
      Argument.optional,
    ),
    repo: repoFlag,
    jobs: Flag.Int("jobs").pipe(
      Flag.withDescription("How many recent jobs to compare"),
      Flag.withDefault(10),
    ),
    json: jsonFlag,
    url: urlFlag,
  },
  (options) => withTransport(options.url, whyMiss(options)),
).pipe(
  Command.withDescription(
    "A target's cache hits and misses across recent CI jobs, and what differed from the last " +
      "job without misses",
  ),
);
