import { beforeAll, describe, expect, it } from "@effect/vitest";
import type { CiReport } from "@warmbuild/api/ci-report/ci-report";
import { makeTestApp, seedTenant, session } from "../helpers.ts";
import { post, report } from "./report-fixtures.ts";

const TENANT = "8008";

const testRun = (failed: number): CiReport["tests"][number] => ({
  title: "Test",
  destination: "iPhone",
  startedAt: 0,
  wallMs: 1,
  waitMs: 0,
  afterMs: 0,
  testMs: 1,
  passed: 5,
  failed,
  skipped: 0,
  flaky: 0,
  total: 5 + failed,
  cases: [],
});

const push = (pr: number, sha: string, failed: number, startedAt: number) =>
  report({
    job: { ...report().job, pr, sha, runId: sha, ref: `refs/pull/${pr}/merge` },
    startedAt,
    tests: [testRun(failed)],
  });

const hintsFor = async (app: ReturnType<typeof makeTestApp>["app"], token: string, pr?: number) => {
  const query = pr === undefined ? "" : `?pr=${pr}`;
  const response = await app.fetch(
    new Request(`http://cache/v1/test-hints${query}`, {
      headers: { authorization: `Bearer ${token}` },
    }),
  );
  return {
    status: response.status,
    body: (await response.json()) as { baselines?: Array<string> },
  };
};

describe("passing pushes in the test hints", () => {
  beforeAll(async () => {
    await seedTenant(TENANT, "pushers");
  });

  it("lists the passing pushes of the pull request asked for, and only those", async () => {
    const { app } = makeTestApp();
    const s = await session(app, {
      repository_owner_id: TENANT,
      repository_owner: "pushers",
      repository: "pushers/app",
      event_name: "pull_request",
      ref: "refs/pull/7/merge",
    });
    const reports = [
      push(7, "first", 0, 1_000),
      push(7, "second", 1, 2_000),
      push(7, "third", 0, 3_000),
      push(8, "other", 0, 4_000),
    ];
    for (const body of reports) expect((await post(app, s.token, body)).status).toBe(204);
    const asked = await hintsFor(app, s.token, 7);
    expect(asked.status).toBe(200);
    expect(asked.body.baselines?.toSorted()).toEqual(["first", "third"]);
    const other = await hintsFor(app, s.token, 8);
    expect(other.body.baselines).toEqual(["other"]);
    const none = await hintsFor(app, s.token, 99);
    expect(none.body.baselines).toEqual([]);
  });

  it("leaves the field out when no pull request is asked for", async () => {
    const { app } = makeTestApp();
    const s = await session(app, {
      repository_owner_id: TENANT,
      repository_owner: "pushers",
      repository: "pushers/app",
      event_name: "pull_request",
      ref: "refs/pull/7/merge",
    });
    const hints = await hintsFor(app, s.token);
    expect(hints.body.baselines).toBeUndefined();
  });
});
