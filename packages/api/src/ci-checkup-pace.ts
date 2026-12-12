import type { GitHubRun } from "./ci-checkup.ts";
import { round } from "./ci-checkup-statistics.ts";

const MIN_PACE_WINDOW_DAYS = 1;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_DAYS = 7;

export const paceOf = (runs: ReadonlyArray<GitHubRun>) => {
  const times = runs.map((run) => Date.parse(run.created_at));
  const from = Math.min(...times);
  const to = Math.max(...times);
  const days = (to - from) / DAY_MS;
  return {
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    days: round(days, 1),
    runs: runs.length,
    runsPerWeek: (runs.length * WEEK_DAYS) / Math.max(days, MIN_PACE_WINDOW_DAYS),
  };
};

type Pace = ReturnType<typeof paceOf>;

export const weekly = (total: number, sampledRuns: number, pace: Pace) =>
  sampledRuns === 0 ? 0 : (total / sampledRuns) * pace.runsPerWeek;
