import { answer, LONG, REPO, scenario } from "./preview-scenario.ts";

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

const FILL_CACHE_DELAY_MS = 900;
const OPEN_PULL_REQUEST_DELAY_MS = 1200;

type RepositoryQuery = { query: { repository: string } };

const isPublicRepository = (repository: string) => repository === REPO;
const isMember = scenario === "member";

export const setupRoutes = {
  githubRepositories: () =>
    answer(() => [
      { fullName: REPO, private: false, defaultBranch: "main" },
      { fullName: `acme-ios/${LONG}`, private: true, defaultBranch: "develop" },
    ]),
  workflows: ({ query }: RepositoryQuery) =>
    answer(() => {
      const contentsReadable = isPublicRepository(query.repository);
      return {
        repository: query.repository,
        defaultBranch: contentsReadable ? "main" : "develop",
        readable: contentsReadable,
        files: contentsReadable ? previewWorkflows : [],
        canOpenPullRequest: contentsReadable && !isMember,
        pullRequestBlocked: isMember ? "role" : contentsReadable ? null : "permission",
      };
    }),
  cacheFill: ({ query }: RepositoryQuery) =>
    answer(() => {
      const actionsAllowed = isPublicRepository(query.repository);
      return {
        repository: query.repository,
        defaultBranch: actionsAllowed ? "main" : "develop",
        canDispatch: actionsAllowed && !isMember,
        blocked: isMember ? "role" : actionsAllowed ? null : "permission",
        workflows: [{ name: "iOS", path: ".github/workflows/ios.yml" }],
      };
    }),
  fillCache: () =>
    answer(
      () => ({
        started: [{ name: "iOS", path: ".github/workflows/ios.yml" }],
        withoutTrigger: [],
      }),
      FILL_CACHE_DELAY_MS,
    ),
  openSetupPullRequest: () =>
    answer(
      () => ({
        number: 1207,
        url: `https://github.com/${REPO}/pull/1207`,
        branch: "warmbuild/set-up-mhx2k1",
      }),
      OPEN_PULL_REQUEST_DELAY_MS,
    ),
};
