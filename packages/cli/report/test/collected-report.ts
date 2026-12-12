import { cpSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collect } from "../src/report.ts";
import { inReport } from "./report-harness.ts";

export const fixtures = join(import.meta.dirname, "fixtures");
export const fixtureWorkspace = join(import.meta.dirname, "../../../../fixtures/ios");
export const log = (name: string) => readFileSync(join(fixtures, name));
export const xcresult = (name: string) =>
  JSON.parse(readFileSync(join(fixtures, `xcresult-${name}.json`), "utf8"));
const buildFixtureTestsJson = () =>
  readFileSync(join(fixtures, "xcresult-build-FixtureTests.json"), "utf8");

const buildOnlyBundle = (args: ReadonlyArray<string>) => {
  if (args.includes("summary"))
    return JSON.stringify({ title: "Build", totalTestCount: 0, passedTests: 0 });
  if (args.includes("tests")) return JSON.stringify({ testNodes: [] });
  if (!args.includes("build")) return undefined;
  const buildLog = JSON.parse(buildFixtureTestsJson());
  const shift = (x: { startTime: number }) => ({ ...x, startTime: x.startTime - 120 });
  return JSON.stringify({
    ...shift(buildLog),
    title: "Building project Fixture with scheme Fixture",
    subsections: buildLog.subsections.map(shift),
  });
};

const fakeXcrun = (args: ReadonlyArray<string>) => {
  if (args[0] === "xcodebuild") return "Xcode 26.6\nBuild version 17F00\n";
  const bundle = args[args.indexOf("--path") + 1]!;
  if (bundle.includes("Build-Only")) return buildOnlyBundle(args);
  const data = xcresult(bundle.includes("FixtureAppTests") ? "FixtureAppTests" : "FixtureTests");
  const what = args.slice(2, 4).join(" ");
  if (what === "test-results summary") return JSON.stringify(data.summary);
  if (what === "test-results tests") return JSON.stringify(data.tests);
  if (args.includes("action")) return JSON.stringify(data.actionLog);
  if (args.includes("build"))
    return bundle.includes("FixtureTests")
      ? buildFixtureTestsJson()
      : JSON.stringify(data.buildLog);
  return undefined;
};

const derivedData = () => {
  const temp = mkdtempSync(join(tmpdir(), "warmbuild-report-"));
  const dd = join(temp, "dd");
  mkdirSync(join(dd, "Logs/Build"), { recursive: true });
  for (const f of ["test-macos.xcactivitylog", "test-ios.xcactivitylog"]) {
    cpSync(join(fixtures, f), join(dd, "Logs/Build", f));
  }
  mkdirSync(join(temp, "Build-Only.xcresult"), { recursive: true });
  for (const name of ["Test-FixtureTests-1.xcresult", "Test-FixtureAppTests-2.xcresult"]) {
    mkdirSync(join(dd, "Logs/Test", name), { recursive: true });
  }
  return temp;
};

export const collected = (budgetMs?: number) => {
  const temp = derivedData();
  const since = Date.now() - 60_000;
  return inReport(collect({ since, workspace: fixtureWorkspace, roots: [temp] }), {
    now: since + 10 * 60_000,
    env: {
      GITHUB_REF: "refs/pull/7/merge",
      GITHUB_JOB: "app",
      GITHUB_RUN_ID: "99",
      GITHUB_EVENT_NAME: "pull_request",
    },
    xcrun: fakeXcrun,
    ...(budgetMs === undefined ? {} : { budgetMs }),
  });
};
