import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { testWorkflows } from "@warmbuild/selection/git/git";
import { runsTests } from "@warmbuild/selection/project/workflows";
import { defaultOptions, select } from "@warmbuild/selection/select";
import { inRepo, trees } from "./repo.ts";

const ARCHIVE_ONLY = `
jobs:
  testflight:
    steps:
      - run: |
          xcodebuild archive \\
            -scheme Billet-test-flight \\
            -archivePath build/Billet.xcarchive
      - run: xcodebuild -exportArchive -archivePath build/Billet.xcarchive
`;

const MULTI_LINE_TEST = `
jobs:
  ios:
    steps:
      - run: |
          xcodebuild \\
            -scheme Billet \\
            test
`;

describe("workflows that run tests", () => {
  it("does not count a workflow that only builds, archives or exports", () => {
    expect(runsTests(ARCHIVE_ONLY)).toBe(false);
    expect(runsTests("run: xcodebuild build -scheme Billet -configuration Release")).toBe(false);
    expect(runsTests("run: ./scripts/test.sh && xcodebuild build -scheme Billet")).toBe(false);
  });

  it("counts xcodebuild test, test-without-building and swift test", () => {
    expect(runsTests("run: xcodebuild test -project A.xcodeproj -scheme A")).toBe(true);
    expect(runsTests("run: xcodebuild -scheme A -destination x test-without-building")).toBe(true);
    expect(runsTests(MULTI_LINE_TEST)).toBe(true);
    expect(runsTests("run: swift test --parallel")).toBe(true);
  });

  it("counts the Warmbuild action", () => {
    expect(runsTests("- uses: warmbuild/action@v1")).toBe(true);
  });

  it("ignores a comment that mentions the command", () => {
    expect(runsTests("# xcodebuild test is run by ios.yml\nrun: echo hi")).toBe(false);
  });

  it.effect("keeps a workflow that runs no tests out of the run-everything rule", () =>
    inRepo((r) =>
      Effect.gen(function* () {
        r.write({
          ".github/workflows/testflight.yml": ARCHIVE_ONLY,
          ".github/workflows/ios.yml": MULTI_LINE_TEST,
        });
        const t = yield* trees(r, r.base);
        const workflows = yield* testWorkflows(r.dir, t.head);
        expect(workflows).toEqual(new Set([".github/workflows/ios.yml"]));
        const s = select(t.base, t.head, [".github/workflows/testflight.yml"], {
          ...defaultOptions,
          testWorkflows: workflows,
        });
        expect(s.all).toBe(false);
        expect(s.reason).toBe("no project or test file changed");
        const ios = select(t.base, t.head, [".github/workflows/ios.yml"], {
          ...defaultOptions,
          testWorkflows: workflows,
        });
        expect(ios.all).toBe(true);
        expect(ios.reason).toBe(".github/workflows/ios.yml changed");
      }),
    ),
  );
});
