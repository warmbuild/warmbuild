import { describe, expect, it } from "@effect/vitest";
import { NodeServices } from "@effect/platform-node";
import { ConfigProvider, Effect, Layer, Schema } from "effect";
import {
  c99,
  type PlanOptions,
  TypecheckPlan,
  planTypecheck,
  xcconfigLines,
} from "@warmbuild/typecheck/plan";
import { pullRequestRepo } from "./pull-request-repo.ts";
import { PACKAGE, SCREEN_BASE, SCREEN_HEAD } from "./typecheck-fixtures.ts";

const planIn = (event: string, options: PlanOptions) =>
  planTypecheck(options).pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        ConfigProvider.layer(ConfigProvider.fromEnvRecord({ GITHUB_EVENT_NAME: event })),
      ),
    ),
  );

describe("type-check plan", () => {
  it.effect(
    "times only the targets a pull request's Swift changes are in, and only in pull requests",
    () =>
      Effect.gen(function* () {
        const repo = pullRequestRepo(
          {
            "packages/features/Package.swift": PACKAGE,
            "packages/features/Sources/FeatureUs/ListScreen.swift": SCREEN_BASE,
            "packages/features/Sources/Other/Other.swift": "let x = 1\n",
            "packages/features/Old/LegacyCode/L.swift": "let l = 1\n",
            "apps/ios/project.yml": "targets:\n  App:\n    type: application\n    sources: [App]\n",
            "apps/ios/App/AppMain.swift": "let a = 1\n",
          },
          {
            "packages/features/Sources/FeatureUs/ListScreen.swift": SCREEN_HEAD,
            "packages/features/Sources/FeatureUs/ListRow.swift": "struct ListRow {}\n",
            "packages/features/Old/LegacyCode/L.swift": "let l = 2\n",
            "apps/ios/App/AppMain.swift": "let a = 2\n",
            "README.md": "docs\n",
          },
        );
        const plan = yield* planIn("pull_request", { repo, now: 1 });
        expect(plan.off).toBeNull();
        expect(plan.targets).toEqual(["App", "FeatureUs", "Legacy"]);
        expect(plan.files["packages/features/Sources/FeatureUs/ListRow.swift"]).toEqual({
          ranges: [[1, 1]],
          added: true,
        });
        expect(plan.files["packages/features/Sources/FeatureUs/ListScreen.swift"]!.added).toBe(
          false,
        );
        expect((yield* planIn("push", { repo })).off).toMatch(/not a pull request/);
        const capped = yield* planIn("pull_request", { repo, maxFiles: 0 });
        expect(capped.targets).toEqual(["App", "FeatureUs", "Legacy"]);
        const bigger = pullRequestRepo(
          {
            "packages/features/Package.swift": PACKAGE,
            "packages/features/Sources/FeatureUs/ListScreen.swift": SCREEN_BASE,
            "packages/features/Sources/FeatureUs/Unchanged.swift": "let u = 1\n",
            "packages/features/Old/LegacyCode/L.swift": "let l = 1\n",
          },
          {
            "packages/features/Sources/FeatureUs/ListScreen.swift": SCREEN_HEAD,
            "packages/features/Old/LegacyCode/L.swift": "let l = 2\n",
          },
        );
        const skipped = yield* planIn("pull_request", { repo: bigger, maxFiles: 0 });
        expect(skipped.targets).toEqual(["Legacy"]);
        expect(skipped.skipped).toEqual([{ target: "FeatureUs", files: 1 }]);
        const lines = xcconfigLines(plan);
        expect(lines).toContain(
          "WARMBUILD_TYPECHECK_TARGET_FeatureUs = $(WARMBUILD_TYPECHECK_FLAGS_$(SWIFT_TREAT_WARNINGS_AS_ERRORS:default=NO))",
        );
        expect(lines.at(-1)).toBe(
          "OTHER_SWIFT_FLAGS = $(inherited) $(WARMBUILD_TYPECHECK_TARGET_$(TARGET_NAME:c99extidentifier))",
        );
        expect(lines[0]).toBe(
          "WARMBUILD_TYPECHECK_FLAGS_NO = -Xfrontend -warn-long-function-bodies=100 -Xfrontend -warn-long-expression-type-checking=100",
        );
        expect(xcconfigLines({ ...plan, targets: [] })).toEqual([]);
        expect(c99("My-App Widget")).toBe("My_App_Widget");
        const decode = Schema.decodeUnknownSync(TypecheckPlan);
        expect(decode(JSON.parse(JSON.stringify(plan)))).toEqual(plan);
      }),
  );

  it.effect("leaves out packages and projects that make warnings errors", () =>
    Effect.gen(function* () {
      const strictPackage = PACKAGE.replace(
        '.target(name: "FeatureUs")',
        '.target(name: "FeatureUs", swiftSettings: [.unsafeFlags(["-warnings-as-errors"])])',
      );
      const repo = pullRequestRepo(
        {
          "packages/features/Package.swift": strictPackage,
          "packages/features/Sources/FeatureUs/ListScreen.swift": SCREEN_BASE,
        },
        { "packages/features/Sources/FeatureUs/ListScreen.swift": SCREEN_HEAD },
      );
      expect((yield* planIn("pull_request", { repo })).off).toMatch(/treat warnings as errors/);
      const project = pullRequestRepo(
        {
          "project.yml":
            "settings:\n  OTHER_SWIFT_FLAGS: -warnings-as-errors\ntargets:\n  App:\n    sources: [App]\n",
          "App/A.swift": "let a = 1\n",
        },
        { "App/A.swift": "let a = 2\n" },
      );
      expect((yield* planIn("pull_request", { repo: project })).off).toMatch(
        /project\.yml treats warnings as errors/,
      );
    }),
  );
});
