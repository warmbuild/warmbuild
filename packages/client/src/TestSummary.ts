import type { TestBundle, TestCase, TestRun } from "@warmbuild/api/CiReport";

// Reads what `xcresulttool get test-results summary|tests` and `get log --type action|build` print
// for one result bundle. Times there are Unix seconds.

interface LogNode {
  readonly title?: string;
  readonly startTime?: number;
  readonly duration?: number;
  readonly subsections?: ReadonlyArray<LogNode>;
}

interface TestNode {
  readonly nodeType?: string;
  readonly name?: string;
  readonly nodeIdentifier?: string;
  readonly result?: string;
  readonly durationInSeconds?: number;
  readonly children?: ReadonlyArray<TestNode>;
}

interface Summary {
  readonly title?: string;
  readonly startTime?: number;
  readonly finishTime?: number;
  readonly passedTests?: number;
  readonly failedTests?: number;
  readonly skippedTests?: number;
  readonly devicesAndConfigurations?: ReadonlyArray<{ readonly device?: { readonly deviceName?: string; readonly osVersion?: string; readonly osBuildNumber?: string; readonly platform?: string } }>;
}

export interface XcresultJson {
  readonly summary: Summary;
  readonly tests: { readonly testNodes?: ReadonlyArray<TestNode> };
  readonly actionLog?: LogNode | undefined;
  readonly buildLog?: LogNode | undefined;
}

const MAX_CASES = 60;

const end = (n: LogNode) => (n.startTime ?? 0) + (n.duration ?? 0);

const suites = (n: LogNode, out: Array<LogNode> = []): Array<LogNode> => {
  for (const s of n.subsections ?? []) {
    // The outermost suite of each test runner; its children are the bundles and classes.
    if (s.title?.startsWith("Run test suite")) out.push(s);
    else suites(s, out);
  }
  return out;
};

const casesOf = (nodes: ReadonlyArray<TestNode>, bundle = "", out: Array<TestCase> = []): Array<TestCase> => {
  for (const n of nodes) {
    if (n.nodeType === "Unit test bundle" || n.nodeType === "UI test bundle") {
      casesOf(n.children ?? [], n.name ?? "", out);
    } else if (n.nodeType === "Test Case") {
      const repetitions = (n.children ?? []).filter((c) => c.nodeType === "Repetition");
      const id = `${bundle ? `${bundle}/` : ""}${(n.nodeIdentifier ?? n.name ?? "").replace(/\(\)$/, "")}`;
      const runs = Math.max(1, repetitions.length);
      const failures = repetitions.length > 0 ? repetitions.filter((r) => r.result === "Failed").length : n.result === "Failed" ? 1 : 0;
      const ms =
        repetitions.length > 0
          ? repetitions.reduce((a, r) => a + (r.durationInSeconds ?? 0) * 1000, 0)
          : (n.durationInSeconds ?? 0) * 1000;
      out.push({ id: id.slice(0, 300), ms: Math.round(ms), result: n.result ?? "unknown", runs, failures });
    } else {
      casesOf(n.children ?? [], bundle, out);
    }
  }
  return out;
};

export const isFlaky = (c: TestCase) => c.failures > 0 && c.result === "Passed";

// Outcomes per test bundle, from every case (not only the ones the report keeps).
const bundlesOf = (nodes: ReadonlyArray<TestNode>): Array<TestBundle> => {
  const out: Array<TestBundle> = [];
  const walk = (ns: ReadonlyArray<TestNode>) => {
    for (const n of ns) {
      if (n.nodeType === "Unit test bundle" || n.nodeType === "UI test bundle") {
        const cases = casesOf([n]);
        out.push({
          name: (n.name ?? "").slice(0, 300),
          total: cases.length,
          passed: cases.filter((c) => c.result === "Passed").length,
          failed: cases.filter((c) => c.result === "Failed").length,
          skipped: cases.filter((c) => c.result === "Skipped").length,
          flaky: cases.filter(isFlaky).length,
          ms: Math.round(n.durationInSeconds !== undefined ? n.durationInSeconds * 1000 : cases.reduce((a, c) => a + c.ms, 0)),
        });
      } else walk(n.children ?? []);
    }
  };
  walk(nodes);
  return out.slice(0, 100);
};

export const summarizeTests = (json: XcresultJson): TestRun => {
  const s = json.summary;
  const start = (s.startTime ?? json.actionLog?.startTime ?? 0) * 1000;
  const finish = (s.finishTime ?? (json.actionLog ? end(json.actionLog) : 0)) * 1000;
  // The test action's log starts with the build; the tests can start once it ends.
  const buildEnd = json.buildLog ? end(json.buildLog) * 1000 : start;
  const ready = Math.max(start, buildEnd);
  const ran = json.actionLog ? suites(json.actionLog) : [];
  const firstTest = ran.length > 0 ? Math.min(...ran.map((r) => (r.startTime ?? 0) * 1000)) : ready;
  const lastTest = ran.length > 0 ? Math.max(...ran.map((r) => end(r) * 1000)) : firstTest;

  const all = casesOf(json.tests.testNodes ?? []);
  const flaky = all.filter(isFlaky);
  const failed = all.filter((c) => c.result === "Failed");
  const slowest = [...all].sort((a, b) => b.ms - a.ms);
  const keep = new Map<string, TestCase>();
  for (const c of [...failed, ...flaky, ...slowest]) {
    if (keep.size >= MAX_CASES) break;
    keep.set(c.id, c);
  }
  const device = s.devicesAndConfigurations?.[0]?.device;
  return {
    title: (s.title ?? "Test").slice(0, 300),
    destination: device ? `${device.deviceName ?? "?"}, ${device.platform ?? ""} ${device.osVersion ?? ""}`.trim().slice(0, 300) : "",
    ...(device?.osVersion && device.osBuildNumber ? { runtime: `${device.platform ?? ""} ${device.osVersion} (${device.osBuildNumber})`.trim().slice(0, 300) } : {}),
    startedAt: Math.round(ready),
    wallMs: Math.round(Math.max(0, finish - ready)),
    waitMs: Math.round(Math.max(0, firstTest - ready)),
    afterMs: Math.round(Math.max(0, finish - lastTest)),
    testMs: Math.round(Math.max(0, lastTest - firstTest)),
    passed: s.passedTests ?? all.filter((c) => c.result === "Passed").length,
    failed: s.failedTests ?? failed.length,
    skipped: s.skippedTests ?? all.filter((c) => c.result === "Skipped").length,
    flaky: flaky.length,
    total: all.length,
    cases: [...keep.values()],
    bundles: bundlesOf(json.tests.testNodes ?? []),
  };
};
