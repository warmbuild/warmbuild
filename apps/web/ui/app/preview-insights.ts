import type { Insights } from "@warmbuild/api";
import { crashGroups } from "@warmbuild/api/crashes";
import { crashRows } from "./preview-crashes.ts";
import { days, job, setupDays, setupJobs } from "./preview-jobs.ts";
import { latest } from "./preview-latest-job.ts";
import { answer, DAY, empty, LONG, NOW, REPO, setup } from "./preview-scenario.ts";

const insights: Insights = {
  crashes: empty ? [] : crashGroups(crashRows),
  repository: REPO,
  jobs: Array.from({ length: 36 }, (_, i) => job(i)),
  split: {},
  findings: [
    {
      kind: "vectors",
      title: "Asset catalogs render vector images at every size",
      saveMs: 24_000,
      detail:
        "38 images keep their vector data, so actool renders each one at every scale and size on every build.",
      fix: "Turn off Preserve Vector Data for images that are only shown at one size.",
      items: [
        { name: "Assets.xcassets/Icons/checkout-badge.imageset", value: "6 sizes" },
        {
          name: "Assets.xcassets/Illustrations/onboarding-step-three-with-a-long-name.imageset",
          value: "4 sizes",
        },
      ],
    },
    {
      kind: "sim",
      title: "The Simulator boots during the job",
      saveMs: 31_000,
      detail: "Each test job waits about 40 s for the Simulator before the first test.",
      fix: "Boot the Simulator in a step before the build, so it boots while Xcode compiles.",
      items: [],
    },
    {
      kind: "none",
      title: "Debug symbols are generated for test builds",
      saveMs: null,
      detail: "dSYMs are written for every test build, which nobody downloads.",
      fix: "Set DEBUG_INFORMATION_FORMAT to dwarf for the Debug configuration.",
      items: [],
    },
  ],
  latest,
  selection: {
    jobs: 24,
    ranAll: 5,
    medianShare: 0.31,
    medianSelected: 198,
    medianTotal: 644,
    savedMsPerJob: 85_000,
    savedMs: 24 * 85_000,
    checkedFailures: 9,
    misses: [
      {
        test: "AppTests/CheckoutFlowTests/testApplyingTwoCouponsKeepsTheCheaperOne",
        sha: "abcdef12aa9f00",
        runId: "9000003",
        at: NOW - DAY,
        pr: 1187,
      },
    ],
  },
};

const INSIGHTS_DELAY_MS = 500;

export const insightRoutes = {
  stats: () =>
    answer(() => ({
      available: true,
      days: empty ? [] : setup ? setupDays : days,
      timeSavedMs: empty || setup ? 0 : 41 * 3600_000,
    })),
  repositories: () =>
    answer(() =>
      empty
        ? []
        : setup
          ? [{ repository: REPO, reports: setupJobs().length, lastAt: NOW }]
          : [
              { repository: REPO, reports: 36, lastAt: NOW },
              { repository: `acme-ios/${LONG}`, reports: 2, lastAt: NOW - DAY },
            ],
    ),
  insights: () =>
    answer(
      () => (setup ? { ...insights, jobs: setupJobs(), findings: [], selection: null } : insights),
      INSIGHTS_DELAY_MS,
    ),
};
