// Dev-only preview: `vite` serves the dashboard with this fake client when the URL has `?preview`,
// so every page can be looked at without a GitHub login. `api.ts` imports it behind
// `import.meta.env.DEV`, which keeps it out of the production bundle.
//
//   ?preview          the site admin with three accounts and 34 accounts to approve
//   ?preview=member   a member of one approved account
//   ?preview=pending  a pending account, app not installed, over its storage quota
//   ?preview=empty    no accounts, no tokens, no reports, nothing in the admin lists
//   ?preview=error    every call after /api/me fails
//   ?preview=loading  every call after /api/me never answers
//   ?preview=first-run   the setup pull request ran against an empty cache; nothing filled it yet
//   ?preview=filled      a push to main filled the cache; no run read from it yet
//   ?preview=first-warm  the first pull request that read the cache, 7:58 → 3:41
import type {
  ApiToken,
  CiReport,
  DayStats,
  Developer,
  Insights,
  Invite,
  InviteLink,
  JobRow,
  Me,
  Tenant,
  WriteRule,
} from "@warmbuild/api";
import { type Crash, crashGroups, crashSignature } from "@warmbuild/api/crashes";
import { Effect } from "effect";
import type { Client } from "./api.ts";

const scenario = new URLSearchParams(window.location.search).get("preview") || "admin";
const NOW = Date.UTC(2026, 10, 12, 15, 30);
const DAY = 86_400_000;
const GB = 1e9;

const LONG = "northwind-mobile-platform-infrastructure-and-release-engineering";
const LOGINS = [
  "acme-ios",
  "bluebird-labs",
  "cobalt",
  "driftwood-apps",
  "ember-studio",
  "fjord",
  "granite-health",
  "harbor",
  "iris-payments",
  "juniper",
  "kestrel-mobile",
  "lumen",
  "marlin",
  "nimbus-weather",
  "orchard",
  "pinecone",
  "quartz-ventures",
  "redwood-games",
  "saffron",
  "tidepool",
  "umber",
  "vantage-retail",
  "willow",
  "xenon",
  "yellowfin",
  "zephyr-travel",
  "alder",
  "basalt",
  "cedar-bank",
  "delta-fitness",
  "elm",
  "foxglove",
  LONG,
  "mikita",
];

const status = (i: number): Tenant["status"] =>
  i % 7 === 3 ? "pending" : i % 11 === 5 ? "revoked" : i % 5 === 1 ? "pending" : "approved";
const tenantAt = (i: number, login: string): Tenant & { members: number } => {
  const quotas = {
    storageBytes: (i % 3 === 0 ? 50 : 20) * GB,
    egressBytes: (i % 4 === 0 ? 500 : 100) * GB,
    ops: (i % 2 ? 10 : 5) * 1e6,
  };
  const share = ((i * 37) % 100) / 100;
  const over = i === 6 ? "storage" : i === 17 ? "egress" : null;
  return {
    id: `t_${String(i + 1).padStart(3, "0")}`,
    login,
    accountType: login === "mikita" ? "User" : "Organization",
    status: status(i),
    regions: ["weur"],
    quotas,
    usage: {
      storageBytes:
        over === "storage" ? quotas.storageBytes * 1.02 : quotas.storageBytes * share * 0.9,
      egressBytes: over === "egress" ? quotas.egressBytes * 1.1 : quotas.egressBytes * share,
      ops: Math.round(quotas.ops * share * 0.6),
    },
    overQuota: over,
    usageSweptAt: NOW - 25 * 60_000,
    installed: i % 9 !== 4,
    createdAt: NOW - (LOGINS.length - i) * 4.3 * DAY,
    members: 1 + ((i * 13) % 48),
  };
};

const empty = scenario === "empty";
let adminTenants = empty ? [] : LOGINS.map((l, i) => tenantAt(i, l));

const mine = (): Me["tenants"] => {
  if (empty) return [];
  if (scenario === "member")
    return [
      {
        id: "t_002",
        login: "bluebird-labs",
        accountType: "Organization",
        status: "approved",
        role: "member",
      },
    ];
  if (scenario === "pending")
    return [
      {
        id: "t_new",
        login: "kestrel-mobile",
        accountType: "Organization",
        status: "pending",
        role: "admin",
      },
    ];
  return [
    { id: "t_034", login: "mikita", accountType: "User", status: "approved", role: "admin" },
    {
      id: "t_001",
      login: "acme-ios",
      accountType: "Organization",
      status: "approved",
      role: "admin",
    },
    { id: "t_033", login: LONG, accountType: "Organization", status: "pending", role: "member" },
  ];
};

const me: Me = {
  user: { id: "1", login: scenario === "member" ? "jordan-lee" : "mikitahimpel", avatarUrl: null },
  isAdmin:
    scenario === "admin" || scenario === "empty" || scenario === "error" || scenario === "loading",
  tenants: mine(),
  installUrl: "https://github.com/apps/warmbuild-dev/installations/new",
  cacheUrl: "https://cache-dev.example",
  actionRef: "warmbuild/action@v1",
};

const tenant = (id: string): Tenant => {
  if (id === "t_new") {
    return {
      ...tenantAt(10, "kestrel-mobile"),
      id,
      status: "pending",
      installed: false,
      overQuota: "storage",
      usage: { storageBytes: 20.4 * GB, egressBytes: 12 * GB, ops: 400_000 },
      quotas: { storageBytes: 20 * GB, egressBytes: 100 * GB, ops: 5e6 },
    };
  }
  const found = adminTenants.find((t) => t.id === id) ?? tenantAt(1, "bluebird-labs");
  const { members: _, ...t } = found;
  return { ...t, usageSweptAt: id === "t_033" ? null : t.usageSweptAt };
};

const days: Array<DayStats> = Array.from({ length: 30 }, (_, i) => {
  const builds = Math.round(
    40 + 30 * Math.sin(i / 2.3) + (i % 7 === 5 || i % 7 === 6 ? -35 : 0) + i * 1.4,
  );
  const b = Math.max(2, builds);
  const hits = Math.round(b * 380 * (0.72 + (i % 5) * 0.04));
  return {
    day: new Date(NOW - (29 - i) * DAY).toISOString().slice(0, 10),
    builds: b,
    hits,
    misses: Math.round(
      hits * (i === 16 ? 0.75 : i === 17 ? 0.4 : i === 18 ? 0.22 : 0.06 + ((i * 7) % 5) * 0.03),
    ),
    bytesDown: hits * 410_000,
    bytesUp: hits * 40_000,
    durationMs: b * 6 * 60_000,
  };
});

let tokens: Array<ApiToken> = empty
  ? []
  : [
      {
        id: "k1",
        name: "CI runner (mac mini, office rack 2)",
        canWrite: true,
        createdBy: "mikitahimpel",
        createdAt: NOW - 40 * DAY,
        expiresAt: NOW + 50 * DAY,
        lastUsedAt: NOW - 2 * 3600_000,
      },
      {
        id: "k2",
        name: "my laptop",
        canWrite: false,
        createdBy: "jordan-lee",
        createdAt: NOW - 12 * DAY,
        expiresAt: null,
        lastUsedAt: NOW - 3 * DAY,
      },
      {
        id: "k3",
        name: "an extremely long token name that someone typed to describe exactly which machine it is for",
        canWrite: false,
        createdBy: "a-very-long-github-login-name",
        createdAt: NOW - 3 * DAY,
        expiresAt: NOW + 27 * DAY,
        lastUsedAt: null,
      },
    ];
let rules: Array<WriteRule> = empty
  ? []
  : [
      { repository: "*", ref: "@default" },
      { repository: "acme-ios/app", ref: "refs/heads/release/*" },
    ];

const REPO = "acme-ios/app";
// The oldest jobs ran before the cache was filled: they are the dashboard's "before".
const FIRST_WARM_JOB = 30;
const job = (i: number): JobRow => {
  const cold = i >= FIRST_WARM_JOB;
  const compile = (cold ? 420_000 : 180_000) + ((i * 7919) % 240_000);
  const tests = 90_000 + ((i * 104_729) % 120_000);
  const split = {
    compile,
    cache: 20_000 + (i % 4) * 9000,
    assets: 25_000,
    link: 14_000,
    scripts: 8000,
    other: 12_000,
    tests,
    waiting: 45_000 + (i % 3) * 15_000,
    outside: 60_000,
  };
  const pr = i % 3 === 0 ? null : 1200 - i;
  return {
    id: 5000 - i,
    createdAt: NOW - i * 5 * 3600_000,
    workflow: i % 4 === 0 ? "Release" : "CI",
    job: i % 4 === 0 ? "archive" : "build-and-test",
    runId: String(9_000_000 + i),
    runAttempt: 1,
    ref: pr === null ? "refs/heads/main" : `refs/pull/${pr}/merge`,
    sha: `${(0xabcdef12 + i).toString(16)}aa9f00`,
    event: pr === null ? "push" : "pull_request",
    pr,
    wallMs: Object.values(split).reduce((a, b) => a + b, 0),
    split,
    cacheHits: cold ? 0 : 3000 + (i % 5) * 200,
    cacheMisses: cold ? 3400 : 200 + (i % 7) * 90,
    passed: 640 - (i % 4),
    failed: i % 6 === 0 ? 2 : 0,
    flaky: i % 5 === 0 ? 1 : 0,
  };
};

const latest: CiReport = {
  version: 1,
  job: {
    workflow: "CI",
    job: "build-and-test",
    runId: "9000000",
    runAttempt: 1,
    sha: "abcdef12aa9f00",
    ref: "refs/heads/main",
    event: "push",
    pr: null,
    runner: "macos-15",
    xcode: "Xcode 26.1 (17B55)",
  },
  startedAt: NOW - 20 * 60_000,
  finishedAt: NOW - 8 * 60_000,
  cache: { hits: 3120, misses: 214, bytesDown: 1.8 * GB, bytesUp: 0.12 * GB },
  builds: [
    {
      title: "Build App",
      startedAt: NOW - 19 * 60_000,
      wallMs: 6.2 * 60_000,
      status: "succeeded",
      categories: {},
      rules: [],
      targets: [
        "App",
        "AppCore",
        "Networking",
        "DesignSystem",
        "FeatureCheckout",
        "FeatureOnboardingAndAccountRecoveryFlowsForEnterpriseCustomers",
        "Analytics",
        "Persistence",
      ].map((name, i) => ({
        name,
        tasks: 400 - i * 40,
        taskMs: 600_000 - i * 60_000,
        compileMs: 240_000 - i * 26_000,
        cacheHits: 400 - i * 30,
        cacheMisses: i * 6,
      })),
      slowTasks: [
        {
          rule: "SwiftCompile",
          target: "AppCore",
          item: "Compiling CheckoutViewModel.swift, CartStore.swift, PriceFormatter.swift, Coupons.swift",
          ms: 48_000,
        },
        { rule: "CompileAssetCatalogVariant", target: "App", item: "Assets.xcassets", ms: 31_000 },
        { rule: "Ld", target: "App", item: "App", ms: 22_500 },
        { rule: "SwiftEmitModule", target: "Networking", item: "Networking", ms: 14_000 },
        {
          rule: "CompileStoryboard",
          target: "FeatureOnboardingAndAccountRecoveryFlowsForEnterpriseCustomers",
          item: "Main.storyboard",
          ms: 9_800,
        },
      ],
      cacheHits: 3120,
      cacheMisses: 214,
    },
  ],
  tests: [
    {
      title: "Test AppTests",
      destination: "iPhone 17",
      startedAt: NOW - 12 * 60_000,
      wallMs: 3 * 60_000,
      waitMs: 40_000,
      afterMs: 6000,
      testMs: 130_000,
      passed: 638,
      failed: 1,
      skipped: 4,
      flaky: 1,
      total: 644,
      cases: [
        {
          id: "AppTests/CheckoutFlowTests/testApplyingTwoCouponsKeepsTheCheaperOneAndShowsAWarning",
          ms: 12_400,
          result: "Failed",
          runs: 2,
          failures: 2,
        },
        {
          id: "AppTests/SyncTests/testOfflineQueueDrains",
          ms: 9_100,
          result: "Passed",
          runs: 2,
          failures: 1,
        },
        {
          id: "AppTests/SnapshotTests/testHomeDarkMode",
          ms: 6_300,
          result: "Passed",
          runs: 1,
          failures: 0,
        },
        {
          id: "NetworkingTests/RetryTests/testBackoff",
          ms: 4_100,
          result: "Passed",
          runs: 1,
          failures: 0,
        },
      ],
    },
  ],
  catalogs: [],
  cars: [],
  problems: [],
};

const crashFrames: Crash["frames"] = [
  {
    module: "libsystem_kernel.dylib",
    symbol: "__pthread_kill",
    file: null,
    line: null,
    own: false,
  },
  { module: "libsystem_c.dylib", symbol: "abort", file: null, line: null, own: false },
  {
    module: "libswiftCore.dylib",
    symbol: "_assertionFailure(_:_:file:line:flags:)",
    file: null,
    line: null,
    own: false,
  },
  {
    module: "App.debug.dylib",
    symbol: "CartStore.applyCoupon(_:)",
    file: "CartStore.swift",
    line: 88,
    own: true,
  },
  {
    module: "App.debug.dylib",
    symbol: "closure #1 in CheckoutView.body.getter",
    file: "CheckoutView.swift",
    line: 41,
    own: true,
  },
  {
    module: "SwiftUICore",
    symbol: "ButtonAction.callAsFunction()",
    file: null,
    line: null,
    own: false,
  },
];
const crash: Crash = {
  process: "App",
  bundleId: "com.acme.app",
  version: "3.2 (412)",
  at: NOW - 3600_000,
  exception: "EXC_BREAKPOINT (SIGTRAP)",
  reason: "Fatal error: Index out of range",
  thread: "com.apple.main-thread",
  frames: crashFrames,
  test: "AppUITests/CheckoutFlowTests/testApplyingTwoCouponsKeepsTheCheaperOneAndShowsAWarning",
  signature: crashSignature("EXC_BREAKPOINT (SIGTRAP)", crashFrames),
  source: "result bundle",
  symbolication: { status: "full", ms: 2400, dsymutil: false, note: "" },
  text: [
    "Process:             App",
    "Identifier:          com.acme.app",
    "",
    "Exception Type:      EXC_BREAKPOINT (SIGTRAP)",
    "",
    "Thread 0 Crashed:: Dispatch queue: com.apple.main-thread",
    ...crashFrames.map(
      (f, i) =>
        `${String(i).padEnd(4)}${f.module.padEnd(32)} ${f.symbol}${f.file ? ` (${f.file}:${f.line})` : ""}`,
    ),
  ].join("\n"),
};
const crashRows = [
  {
    id: 1036,
    createdAt: NOW - 3600_000,
    report: {
      job: { runId: "9000036", runAttempt: 1, ref: "refs/pull/1190/merge", pr: 1190, sha: "abc" },
      crashes: [crash],
    },
  },
  {
    id: 1030,
    createdAt: NOW - 2 * DAY,
    report: {
      job: { runId: "9000030", runAttempt: 1, ref: "refs/heads/main", pr: null, sha: "def" },
      crashes: [crash],
    },
  },
];

const previewWorkflows = [
  {
    path: ".github/workflows/ios.yml",
    text: `name: iOS
on:
  push:
    branches: [main]
  pull_request:
jobs:
  build:
    runs-on: macos-15
    steps:
      - uses: actions/checkout@v4
      - run: xcodebuild build -scheme App -destination 'generic/platform=iOS Simulator'
`,
  },
  {
    path: ".github/workflows/lint.yml",
    text: "on: pull_request\njobs:\n  lint:\n    runs-on: ubuntu-latest\n    steps:\n      - run: swiftlint\n",
  },
];

// The way to the first warm run, for the ?preview=first-run, filled and first-warm scenarios.
const SETUP_SCENARIOS = ["first-run", "filled", "first-warm"];
const setup = SETUP_SCENARIOS.includes(scenario);
const setupJob = (
  index: number,
  options: { pr: number | null; minutes: number; hits: number; uploaded: number },
): JobRow => ({
  ...job(index + 1),
  id: 100 - index,
  createdAt: NOW - index * 3 * 3600_000,
  workflow: "CI",
  job: "build-and-test",
  ref: options.pr === null ? "refs/heads/main" : `refs/pull/${options.pr}/merge`,
  event: options.pr === null ? "push" : "pull_request",
  pr: options.pr,
  wallMs: options.minutes * 60_000,
  cacheHits: options.hits,
  cacheMisses: options.hits > 0 ? 40 : 3400,
  uploadedBytes: options.uploaded,
});
const fillRun = (index: number) =>
  setupJob(index, { pr: null, minutes: 7 + 58 / 60, hits: 0, uploaded: 1.4 * GB });
const setupPullRequest = (index: number) =>
  setupJob(index, { pr: 12, minutes: 8 + 5 / 60, hits: 0, uploaded: 0 });
const setupJobs = (): Array<JobRow> => {
  if (scenario === "first-run") return [setupPullRequest(0)];
  if (scenario === "filled") return [fillRun(0), setupPullRequest(1)];
  return [
    setupJob(0, { pr: 13, minutes: 3 + 41 / 60, hits: 3360, uploaded: 0 }),
    fillRun(1),
    setupPullRequest(2),
  ];
};
const setupDays: Array<DayStats> = [
  {
    day: new Date(NOW).toISOString().slice(0, 10),
    builds: setup ? setupJobs().length : 0,
    hits: setup ? setupJobs().reduce((sum, row) => sum + row.cacheHits, 0) : 0,
    misses: 3400,
    bytesDown: 0,
    bytesUp: scenario === "first-run" ? 0 : 1.4 * GB,
    durationMs: 20 * 60_000,
  },
];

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

const audit = empty
  ? []
  : Array.from({ length: 18 }, (_, i) => ({
      id: 100 - i,
      at: NOW - i * 7 * 3600_000,
      adminId: "35845120",
      adminLogin: "mikitahimpel",
      action: ["tenant.approve", "tenant.quotas", "tenant.revoke"][i % 3]!,
      tenantId: adminTenants[(i * 5) % adminTenants.length]?.id ?? null,
      detail:
        i % 3 === 1
          ? `{"storageBytes":50000000000,"egressBytes":500000000000,"ops":10000000,"previous":{"storageBytes":20000000000}}`
          : `status → ${["approved", "", "revoked"][i % 3]}`,
    }));

// Answers after a short delay, so loading states show; fails or hangs in the error and loading scenarios.
let autoApprove = true;
let inviteLinks: Array<InviteLink> = empty
  ? []
  : [
      {
        id: "inl_1",
        code: "iosdevweekly",
        url: "https://warmbuild.example/r/iosdevweekly",
        label: "iOS Dev Weekly, issue 712",
        creditCents: 10_000,
        maxRedemptions: 30,
        redemptions: 18,
        createdBy: "1",
        createdAt: NOW - 20 * DAY,
        expiresAt: null,
        disabledAt: null,
        status: "active",
      },
      {
        id: "inl_2",
        code: "jane-acme",
        url: "https://warmbuild.example/r/jane-acme",
        label: "jane",
        creditCents: 0,
        maxRedemptions: 5,
        redemptions: 5,
        createdBy: "1",
        createdAt: NOW - 9 * DAY,
        expiresAt: null,
        disabledAt: null,
        status: "exhausted",
      },
      {
        id: "inl_3",
        code: "h4ckm2qz",
        url: "https://warmbuild.example/r/h4ckm2qz",
        label: "twitter",
        creditCents: 5_000,
        maxRedemptions: 30,
        redemptions: 2,
        createdBy: "1",
        createdAt: NOW - 70 * DAY,
        expiresAt: NOW - 10 * DAY,
        disabledAt: null,
        status: "expired",
      },
    ];

const answer = <A>(value: () => A, ms = 350): Effect.Effect<A, unknown> => {
  if (scenario === "loading") return Effect.never;
  if (scenario === "error")
    return Effect.fail({
      _tag: "Unavailable",
      message: "The dashboard API did not answer (503). Try again in a minute.",
    }).pipe(Effect.delay(ms));
  return Effect.sync(value).pipe(Effect.delay(ms));
};
type P = { params: { tenantId: string; tokenId?: string } };

const dev = (
  userId: string,
  login: string,
  access: Developer["access"],
  o: Partial<Developer> = {},
): Developer => ({
  userId,
  login,
  avatarUrl: null,
  access,
  repositories: [],
  accessUntil: null,
  tokens: 1,
  lastUsedAt: NOW - 3600_000,
  builds: 0,
  lastBuildAt: null,
  hits: 0,
  misses: 0,
  revoked: false,
  ...o,
});
let developers: Array<Developer> = empty
  ? []
  : [
      dev("1", "mikitahimpel", "admin", {
        builds: 41,
        lastBuildAt: NOW - 12 * 60_000,
        hits: 38_120,
        misses: 1_402,
      }),
      dev("2", "nexishq", "github", {
        repositories: [REPO],
        builds: 17,
        lastBuildAt: NOW - 3 * 3600_000,
        hits: 14_002,
        misses: 3_550,
      }),
      dev("3", "contractor-with-a-very-long-github-login", "invite", {
        repositories: [REPO],
        accessUntil: NOW + 9 * DAY,
        builds: 2,
        lastBuildAt: NOW - 2 * DAY,
        hits: 210,
        misses: 1_890,
      }),
      dev("4", "former-teammate", "former", {
        tokens: 0,
        lastUsedAt: NOW - 20 * DAY,
        revoked: true,
      }),
    ];
let invites: Array<Invite> = empty
  ? []
  : [
      {
        id: "i1",
        repository: REPO,
        note: "Design contractor",
        createdBy: "mikitahimpel",
        createdAt: NOW - 5 * DAY,
        expiresAt: NOW + 9 * DAY,
        uses: 1,
        revoked: false,
      },
      {
        id: "i2",
        repository: "*",
        note: "",
        createdBy: "mikitahimpel",
        createdAt: NOW - 40 * DAY,
        expiresAt: NOW - 10 * DAY,
        uses: 3,
        revoked: false,
      },
    ];

const client = {
  account: {
    team: () =>
      answer(() => ({
        statsAvailable: true,
        developers: setup ? developers.map((d) => ({ ...d, builds: 0 })) : developers,
      })),
    revokeDeveloper: ({ params }: { params: { userId: string } }) =>
      answer(
        () =>
          void (developers = developers.map((d) =>
            d.userId === params.userId ? { ...d, revoked: true } : d,
          )),
      ),
    restoreDeveloper: ({ params }: { params: { userId: string } }) =>
      answer(
        () =>
          void (developers = developers.map((d) =>
            d.userId === params.userId ? { ...d, revoked: false } : d,
          )),
      ),
    invites: () => answer(() => invites),
    createInvite: ({
      payload,
    }: {
      payload: { repository: string; note: string; expiresInDays: number };
    }) =>
      answer(() => {
        const invite = {
          id: `i${invites.length + 10}`,
          repository: payload.repository,
          note: payload.note,
          createdBy: me.user.login,
          createdAt: NOW,
          expiresAt: NOW + payload.expiresInDays * DAY,
          uses: 0,
          revoked: false,
        };
        invites = [invite, ...invites];
        return {
          url: `${window.location.origin}/app/#/invite/wbi_preview0123456789abcdefghijklmnopqrstuv`,
          invite,
        };
      }),
    revokeInvite: ({ params }: { params: { inviteId: string } }) =>
      answer(
        () =>
          void (invites = invites.map((i) =>
            i.id === params.inviteId ? { ...i, revoked: true } : i,
          )),
      ),
    redeemInvite: () =>
      answer(() => ({
        tenant: "acme-ios",
        repository: REPO,
        expiresAt: NOW + 14 * DAY,
        webUrl: window.location.origin,
      })),
    me: () => Effect.succeed(me).pipe(Effect.delay(200)),
    credits: () =>
      answer(() =>
        empty
          ? { balanceCents: 0, entries: [] }
          : {
              balanceCents: 10_000,
              entries: [
                {
                  id: 1,
                  amountCents: 10_000,
                  reason: "invite",
                  inviteCode: "iosdevweekly",
                  note: "",
                  createdAt: NOW - 12 * DAY,
                  expiresAt: null,
                },
              ],
            },
      ),
    redeemInviteLink: ({ params }: P) =>
      answer(() => ({
        code: "iosdevweekly",
        creditCents: 10_000,
        tenant: {
          ...tenant(params.tenantId),
          status: "approved" as const,
          inviteCode: "iosdevweekly",
        },
      })),
    // Like the API, an id that names no account is not found (try #/t/nope).
    tenant: ({ params }: P) =>
      params.tenantId === "nope"
        ? Effect.fail({ _tag: "NotFound", message: "no such tenant" }).pipe(Effect.delay(350))
        : answer(() => tenant(params.tenantId)),
    stats: () =>
      answer(() => ({
        available: true,
        days: empty ? [] : setup ? setupDays : days,
        timeSavedMs: empty || setup ? 0 : 41 * 3600_000,
      })),
    tokens: () => answer(() => tokens),
    createToken: ({
      payload,
    }: P & { payload: { name: string; canWrite: boolean; expiresInDays: number | null } }) =>
      answer(() => {
        const t = {
          id: `k${tokens.length + 10}`,
          name: payload.name,
          canWrite: payload.canWrite,
          createdBy: me.user.login,
          createdAt: NOW,
          expiresAt: payload.expiresInDays ? NOW + payload.expiresInDays * DAY : null,
          lastUsedAt: null,
        };
        tokens = [t, ...tokens];
        return {
          token: "wb_live_preview_0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJ",
          apiToken: t,
        };
      }),
    revokeToken: ({ params }: P) =>
      answer(() => void (tokens = tokens.filter((t) => t.id !== params.tokenId))),
    rules: () => answer(() => ({ rules })),
    setRules: ({ payload }: P & { payload: { rules: Array<WriteRule> } }) =>
      answer(() => {
        rules = [...payload.rules];
        return { rules };
      }),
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
        () =>
          setup ? { ...insights, jobs: setupJobs(), findings: [], selection: null } : insights,
        500,
      ),
    githubRepositories: () =>
      answer(() => [
        { fullName: REPO, private: false, defaultBranch: "main" },
        { fullName: `acme-ios/${LONG}`, private: true, defaultBranch: "develop" },
      ]),
    // The public repository's files are readable; the private one's need the Contents permission.
    workflows: ({ query }: { query: { repository: string } }) =>
      answer(() => ({
        repository: query.repository,
        defaultBranch: query.repository === REPO ? "main" : "develop",
        readable: query.repository === REPO,
        files: query.repository === REPO ? previewWorkflows : [],
        // The public repository's App may open pull requests; a member may not.
        canOpenPullRequest: query.repository === REPO && scenario !== "member",
        pullRequestBlocked:
          scenario === "member" ? "role" : query.repository === REPO ? null : "permission",
      })),
    // The public repository's App may start workflows; the private one's lacks the Actions permission.
    cacheFill: ({ query }: { query: { repository: string } }) =>
      answer(() => ({
        repository: query.repository,
        defaultBranch: query.repository === REPO ? "main" : "develop",
        canDispatch: query.repository === REPO && scenario !== "member",
        blocked: scenario === "member" ? "role" : query.repository === REPO ? null : "permission",
        workflows: [{ name: "iOS", path: ".github/workflows/ios.yml" }],
      })),
    fillCache: () =>
      answer(
        () => ({
          started: [{ name: "iOS", path: ".github/workflows/ios.yml" }],
          withoutTrigger: [],
        }),
        900,
      ),
    openSetupPullRequest: () =>
      answer(
        () => ({
          number: 1207,
          url: `https://github.com/${REPO}/pull/1207`,
          branch: "warmbuild/set-up-mhx2k1",
        }),
        1200,
      ),
    crash: () =>
      answer(() => ({
        repository: REPO,
        reportId: 1036,
        index: 0,
        job: { ...latest.job, runId: "9000036", ref: "refs/pull/1190/merge", pr: 1190 },
        crash,
      })),
  },
  admin: {
    growth: ({ query }: { query: { days?: string } }) =>
      answer(() => {
        const n = Number(query.days ?? "30");
        const daily = Array.from({ length: n }, (_, i) => {
          const d = new Date(NOW - (n - 1 - i) * DAY).toISOString().slice(0, 10);
          const v = empty ? 0 : 40 + ((i * 37) % 60);
          return {
            day: d,
            visits: v,
            installScripts: Math.round(v / 6),
            signIns: Math.round(v / 15),
            installs: Math.round(v / 30),
            activated: i % 4 === 0 ? 1 : 0,
          };
        });
        const sum = (k: "visits" | "installScripts" | "signIns" | "installs" | "activated") =>
          daily.reduce((s, d) => s + d[k], 0);
        return {
          days: n,
          eventsAvailable: true,
          usageAvailable: true,
          funnel: {
            visits: sum("visits"),
            installScripts: sum("installScripts"),
            signIns: sum("signIns"),
            installs: sum("installs"),
            approved: sum("installs"),
            ciSessions: Math.round(sum("installs") * 0.7),
            activated: sum("activated"),
            warmPullRequests: Math.round(sum("activated") / 2),
          },
          events: empty
            ? {}
            : {
                page_view: sum("visits"),
                install_script: sum("installScripts"),
                "sign_in:new": sum("signIns"),
                "sign_in:returning": 41,
                cli_login: 12,
                mcp_sign_in: 3,
                install_copy: 77,
              },
          daily,
          referrers: empty
            ? []
            : [
                { host: "news.ycombinator.com", visits: 420 },
                { host: "github.com", visits: 133 },
                { host: "iosdevweekly.com", visits: 87 },
              ],
          campaigns: empty
            ? []
            : [
                { source: "newsletter", medium: "email", campaign: "launch", visits: 91 },
                { source: "twitter", medium: "", campaign: "", visits: 40 },
              ],
          invites: inviteLinks.map((l, i) => ({
            code: l.code,
            label: l.label,
            status: l.status,
            visits: 30 - i * 9,
            redemptions: Math.max(0, 6 - i * 3),
            totalRedemptions: l.redemptions,
            maxRedemptions: l.maxRedemptions,
          })),
          weeklyActive: Array.from({ length: 12 }, (_, i) => ({
            week: new Date(NOW - (11 - i) * 7 * DAY).toISOString().slice(0, 10),
            tenants: empty ? 0 : 3 + i * 2,
          })),
          retention: { week2: { cohort: 14, retained: 9 }, week4: { cohort: 9, retained: 5 } },
          warmRepositories: empty ? 0 : 11,
        };
      }),
    settings: () => answer(() => ({ autoApprove })),
    setSettings: ({ payload }: { payload: { autoApprove: boolean } }) =>
      answer(() => {
        autoApprove = payload.autoApprove;
        return { autoApprove };
      }),
    inviteLinks: () => answer(() => inviteLinks),
    createInviteLink: ({
      payload,
    }: {
      payload: {
        code: string;
        label: string;
        creditCents: number;
        maxRedemptions: number;
        expiresInDays: number | null;
      };
    }) =>
      answer(() => {
        const code = payload.code || "k7pq3xwm";
        const link: InviteLink = {
          id: `inl_${inviteLinks.length + 10}`,
          code,
          url: `${window.location.origin}/r/${code}`,
          label: payload.label,
          creditCents: payload.creditCents,
          maxRedemptions: payload.maxRedemptions,
          redemptions: 0,
          createdBy: me.user.id,
          createdAt: NOW,
          expiresAt: payload.expiresInDays ? NOW + payload.expiresInDays * DAY : null,
          disabledAt: null,
          status: "active",
        };
        inviteLinks = [link, ...inviteLinks];
        return link;
      }),
    setInviteLinkActive: ({
      params,
      payload,
    }: {
      params: { linkId: string };
      payload: { active: boolean };
    }) =>
      answer(() => {
        inviteLinks = inviteLinks.map((l) =>
          l.id === params.linkId
            ? {
                ...l,
                disabledAt: payload.active ? null : NOW,
                status: payload.active ? "active" : "disabled",
              }
            : l,
        );
        return inviteLinks.find((l) => l.id === params.linkId);
      }),
    inviteLinkRedemptions: () =>
      answer(() =>
        adminTenants.slice(0, 4).map((t, i) => ({
          tenantId: t.id,
          login: t.login,
          status: t.status,
          userId: String(100 + i),
          userLogin: `dev-${i}`,
          creditCents: 10_000,
          createdAt: NOW - i * DAY,
        })),
      ),
    tenants: () => answer(() => adminTenants),
    audit: () => answer(() => audit),
    teamRequests: () =>
      answer(() =>
        empty
          ? []
          : [
              {
                id: "trq_2",
                createdAt: NOW - 3 * 3_600_000,
                email: "lena@kestrel.app",
                organization: "kestrel-mobile",
                size: "6-20",
                note: "40 PR builds a day on macos-15.",
                page: "/",
                userAgent: "Mozilla/5.0",
              },
              {
                id: "trq_1",
                createdAt: NOW - 2 * DAY,
                email: "ops@acme.io",
                organization: "",
                size: "",
                note: "",
                page: "/",
                userAgent: "Mozilla/5.0",
              },
            ],
      ),
    setStatus: ({ params, payload }: P & { payload: { status: Tenant["status"] } }) =>
      answer(() => {
        adminTenants = adminTenants.map((t) =>
          t.id === params.tenantId ? { ...t, status: payload.status } : t,
        );
        return tenant(params.tenantId);
      }),
    setQuotas: ({ params, payload }: P & { payload: Tenant["quotas"] }) =>
      answer(() => {
        adminTenants = adminTenants.map((t) =>
          t.id === params.tenantId ? { ...t, quotas: payload } : t,
        );
        return tenant(params.tenantId);
      }),
  },
} as unknown as Client;

export const previewClient = Effect.succeed(client);
