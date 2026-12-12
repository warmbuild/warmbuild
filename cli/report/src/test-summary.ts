import type { TestBundle, TestCase, TestRun } from "@warmbuild/api/ci-report/ci-report";
import type { LogNode, TestNode, TestSummary, XcresultTests } from "@warmbuild/xcode/xcresult";

// Times in xcresulttool's output are Unix seconds, not Apple's epoch.
const MAX_CASES = 60;
const MAX_BUNDLES = 100;
const NAME_CHARS = 300;

const endOf = (node: LogNode) => (node.startTime ?? 0) + (node.duration ?? 0);

const isTestBundle = (node: TestNode) =>
  node.nodeType === "Unit test bundle" || node.nodeType === "UI test bundle";

const suitesOf = (node: LogNode): Array<LogNode> =>
  (node.subsections ?? []).flatMap((section) =>
    section.title?.startsWith("Run test suite") ? [section] : suitesOf(section),
  );

const caseId = (bundle: string, node: TestNode) => {
  const name = (node.nodeIdentifier ?? node.name ?? "").replace(/\(\)$/, "");
  return bundle ? `${bundle}/${name}` : name;
};

const durationMs = (node: TestNode) => (node.durationInSeconds ?? 0) * 1000;

const testCaseOf = (bundle: string, node: TestNode): TestCase => {
  const repetitions = (node.children ?? []).filter((child) => child.nodeType === "Repetition");
  const repeated = repetitions.length > 0;
  const failures = repeated
    ? repetitions.filter((repetition) => repetition.result === "Failed").length
    : Number(node.result === "Failed");
  const ms = repeated
    ? repetitions.reduce((total, repetition) => total + durationMs(repetition), 0)
    : durationMs(node);
  return {
    id: caseId(bundle, node).slice(0, NAME_CHARS),
    ms: Math.round(ms),
    result: node.result ?? "unknown",
    runs: Math.max(1, repetitions.length),
    failures,
  };
};

const casesOf = (nodes: ReadonlyArray<TestNode>, bundle = ""): Array<TestCase> =>
  nodes.flatMap((node) => {
    if (isTestBundle(node)) return casesOf(node.children ?? [], node.name ?? "");
    if (node.nodeType === "Test Case") return [testCaseOf(bundle, node)];
    return casesOf(node.children ?? [], bundle);
  });

export const isFlaky = (testCase: TestCase) =>
  testCase.failures > 0 && testCase.result === "Passed";

const withResult = (cases: ReadonlyArray<TestCase>, result: string) =>
  cases.filter((testCase) => testCase.result === result);

const bundleOf = (node: TestNode): TestBundle => {
  const cases = casesOf([node]);
  const casesMs = cases.reduce((total, testCase) => total + testCase.ms, 0);
  return {
    name: (node.name ?? "").slice(0, NAME_CHARS),
    total: cases.length,
    passed: withResult(cases, "Passed").length,
    failed: withResult(cases, "Failed").length,
    skipped: withResult(cases, "Skipped").length,
    flaky: cases.filter(isFlaky).length,
    ms: Math.round(node.durationInSeconds === undefined ? casesMs : node.durationInSeconds * 1000),
  };
};

const testBundlesOf = (nodes: ReadonlyArray<TestNode>): Array<TestBundle> =>
  nodes.flatMap((node) =>
    isTestBundle(node) ? [bundleOf(node)] : testBundlesOf(node.children ?? []),
  );

const casesToKeep = (all: ReadonlyArray<TestCase>) => {
  const slowest = [...all].sort((a, b) => b.ms - a.ms);
  const kept = new Map<string, TestCase>();
  for (const testCase of [...withResult(all, "Failed"), ...all.filter(isFlaky), ...slowest]) {
    if (kept.size >= MAX_CASES) break;
    kept.set(testCase.id, testCase);
  }
  return [...kept.values()];
};

type Device = NonNullable<NonNullable<TestSummary["devicesAndConfigurations"]>[number]["device"]>;

const destinationOf = (device: Device | undefined) => {
  if (!device) return "";
  const platform = `${device.platform ?? ""} ${device.osVersion ?? ""}`;
  return `${device.deviceName ?? "?"}, ${platform}`.trim().slice(0, NAME_CHARS);
};

const runtimeOf = (device: Device | undefined) => {
  if (!device?.osVersion || !device.osBuildNumber) return {};
  const runtime = `${device.platform ?? ""} ${device.osVersion} (${device.osBuildNumber})`;
  return { runtime: runtime.trim().slice(0, NAME_CHARS) };
};

interface Phases {
  readonly ready: number;
  readonly firstTest: number;
  readonly lastTest: number;
  readonly finish: number;
}

const phasesOf = (json: XcresultTests): Phases => {
  const summary = json.summary;
  const start = (summary.startTime ?? json.actionLog?.startTime ?? 0) * 1000;
  const finish = (summary.finishTime ?? (json.actionLog ? endOf(json.actionLog) : 0)) * 1000;
  const buildEnd = json.buildLog ? endOf(json.buildLog) * 1000 : start;
  const ready = Math.max(start, buildEnd);
  const suites = json.actionLog ? suitesOf(json.actionLog) : [];
  if (suites.length === 0) return { ready, firstTest: ready, lastTest: ready, finish };
  const firstTest = Math.min(...suites.map((suite) => (suite.startTime ?? 0) * 1000));
  const lastTest = Math.max(...suites.map((suite) => endOf(suite) * 1000));
  return { ready, firstTest, lastTest, finish };
};

const nonNegative = (ms: number) => Math.round(Math.max(0, ms));

export const summarizeTests = (json: XcresultTests): TestRun => {
  const summary = json.summary;
  const { ready, firstTest, lastTest, finish } = phasesOf(json);
  const all = casesOf(json.tests.testNodes ?? []);
  const device = summary.devicesAndConfigurations?.[0]?.device;
  return {
    title: (summary.title ?? "Test").slice(0, NAME_CHARS),
    destination: destinationOf(device),
    ...runtimeOf(device),
    startedAt: Math.round(ready),
    wallMs: nonNegative(finish - ready),
    waitMs: nonNegative(firstTest - ready),
    afterMs: nonNegative(finish - lastTest),
    testMs: nonNegative(lastTest - firstTest),
    passed: summary.passedTests ?? withResult(all, "Passed").length,
    failed: summary.failedTests ?? withResult(all, "Failed").length,
    skipped: summary.skippedTests ?? withResult(all, "Skipped").length,
    flaky: all.filter(isFlaky).length,
    total: all.length,
    cases: casesToKeep(all),
    bundles: testBundlesOf(json.tests.testNodes ?? []).slice(0, MAX_BUNDLES),
  };
};
