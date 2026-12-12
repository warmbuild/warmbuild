import type { DayStats, JobRow } from "@warmbuild/api";
import { describe, expect, it } from "vitest";
import { fillStateOf, showsChecklist } from "../../ui/app/overview/first-warm.ts";

const MINUTE = 60_000;

const job = (id: number, minutes: number, hits: number, uploadedBytes: number): JobRow => ({
  id,
  createdAt: id,
  workflow: "CI",
  job: "build",
  runId: String(id),
  runAttempt: 1,
  ref: "refs/heads/main",
  sha: "abc",
  event: "push",
  pr: null,
  wallMs: minutes * MINUTE,
  split: {},
  cacheHits: hits,
  cacheMisses: 100,
  passed: 0,
  failed: 0,
  flaky: 0,
  uploadedBytes,
});
const noDays: ReadonlyArray<DayStats> = [];

describe("the way to the first warm run", () => {
  const pullRequest = job(1, 8, 0, 0);
  const fill = job(2, 8, 0, 1e9);

  it("waits while nothing wrote the cache", () => {
    expect(fillStateOf([pullRequest], noDays)).toEqual({ kind: "waiting" });
  });

  it("is filled once a job or a day wrote to it", () => {
    expect(fillStateOf([fill, pullRequest], noDays)).toEqual({ kind: "filled" });
    const day = {
      day: "2026-11-29",
      builds: 1,
      hits: 0,
      misses: 9,
      bytesDown: 0,
      bytesUp: 5,
      durationMs: 0,
    };
    expect(fillStateOf([pullRequest], [day])).toEqual({ kind: "filled" });
  });

  it("names the first warm job with its time against the runs before it", () => {
    const warm = job(3, 4, 900, 0);
    const later = job(4, 3, 950, 0);
    const state = fillStateOf([later, warm, fill, pullRequest], noDays);
    expect(state).toMatchObject({ kind: "warm", job: { id: 3 } });
    expect(state.kind === "warm" && state.speedup).toMatchObject({
      kind: "compared",
      beforeMs: 8 * MINUTE,
    });
    expect(showsChecklist([warm, fill])).toBe(true);
    expect(showsChecklist([later, warm, fill])).toBe(false);
  });
});
