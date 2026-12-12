import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { devPaths } from "../../src/dev.ts";
import { writeXcconfig, xcconfigEnabled } from "../../src/dev-xcconfig.ts";
import { gitCheckout, linkRepo, readRepos } from "../../src/linked/repos.ts";
import { readProjects, scanLinked } from "../../src/linked/worktrees.ts";
import { assignSlots } from "../../src/linked/worktree-slots.ts";
import { git, repoWithWorktrees, temp } from "./repo-fixtures.ts";

describe("checkouts", () => {
  it.live("maps the repository root, not the directory the build starts in", () =>
    Effect.gen(function* () {
      const { main } = repoWithWorktrees();
      expect(yield* gitCheckout(join(main, "ios"))).toBe(main);
      expect(yield* gitCheckout(temp())).toBeUndefined();
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("maps every worktree of a linked repository, each build its own checkout", () =>
    Effect.gen(function* () {
      const { dir, main } = repoWithWorktrees();
      const paths = devPaths(temp());
      expect(yield* scanLinked(paths)).toMatchObject({ worktrees: [], projects: new Map() });
      writeFileSync(join(main, "ios", "project.yml"), "name: App\n");
      mkdirSync(join(main, "Packages", "Kit"), { recursive: true });
      writeFileSync(
        join(main, "Packages", "Kit", "Package.swift"),
        'let package = Package(\n  name: "Kit",\n  targets: [])\n',
      );
      git(main, "add", "-A");
      git(main, "commit", "-m", "projects");
      expect((yield* linkRepo(paths, join(dir, "app-feature")))?.checkout).toBe(
        join(dir, "app-feature"),
      );
      const linked = yield* scanLinked(paths);
      expect(linked.worktrees).toEqual([
        main,
        join(dir, "app-feature"),
        join(main, ".worktrees", "nested"),
      ]);
      expect(linked.projects).toEqual(
        new Map([
          ["App", "ios"],
          ["Kit", "Packages/Kit"],
        ]),
      );
      yield* writeXcconfig(paths, true, linked.projects);
      const text = readFileSync(paths.xcconfig, "utf8");
      expect(text).toContain("WARMBUILD_ROOT_App = $(SRCROOT)/..\n");
      expect(text).toContain("WARMBUILD_ROOT_Kit = $(SRCROOT)/../..\n");
      expect(text).toContain(
        "WARMBUILD_CHECKOUT_RAW = $(WARMBUILD_ROOT_$(PROJECT_NAME):default=/dev/null/warmbuild-unmapped)\n",
      );
      const swift = text.split("\n").find((l) => l.startsWith("WARMBUILD_SWIFT_MAPS_all = "))!;
      expect(swift.endsWith(" $(WARMBUILD_CHECKOUT)=/tmp/warmbuild/src")).toBe(true);
      expect(text).not.toContain(main);
      expect(text).toContain(`COMPILATION_CACHE_REMOTE_SERVICE_PATH = ${paths.socket}`);
      expect(text).toContain(
        "COMPILATION_CACHE_CAS_PATH = $(WARMBUILD_DERIVED_DATA)/CompilationCache.noindex\n",
      );
      expect(yield* xcconfigEnabled(paths)).toBe(true);
      expect(yield* readProjects(paths)).toEqual(linked.projects);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("maps a project where most worktrees have it, and leaves out a tie", () =>
    Effect.gen(function* () {
      const { dir, main } = repoWithWorktrees();
      const paths = devPaths(temp());
      writeFileSync(join(main, "ios", "project.yml"), "name: App\n");
      git(main, "add", "-A");
      git(main, "commit", "-m", "app");
      const other = join(dir, "other");
      mkdirSync(other);
      git(other, "init");
      writeFileSync(join(other, "project.yml"), "name: App\n");
      git(other, "add", "-A");
      git(other, "commit", "-m", "app");
      yield* linkRepo(paths, main);
      yield* linkRepo(paths, other);
      const linked = yield* scanLinked(paths);
      expect(linked.projects.has("App")).toBe(false);
      expect(linked.conflicts).toEqual(["App"]);
      const third = join(dir, "third");
      mkdirSync(join(third, "ios"), { recursive: true });
      git(third, "init");
      writeFileSync(join(third, "ios", "project.yml"), "name: App\n");
      git(third, "add", "-A");
      git(third, "commit", "-m", "app");
      yield* linkRepo(paths, third);
      expect(yield* scanLinked(paths)).toMatchObject({ conflicts: [] });
      expect((yield* scanLinked(paths)).projects.get("App")).toBe("ios");
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("start on a slow Mac", () => {
  it.live(
    "records each repository once, by its main checkout, and reads 1.9.0's .git entries as the same one",
    () =>
      Effect.gen(function* () {
        const { dir, main } = repoWithWorktrees();
        const paths = devPaths(temp());
        writeFileSync(paths.repos, JSON.stringify({ repos: [main, join(main, ".git")] }));
        expect(yield* readRepos(paths)).toEqual([main]);
        expect((yield* scanLinked(paths)).worktrees).toEqual([
          main,
          join(dir, "app-feature"),
          join(main, ".worktrees", "nested"),
        ]);
        expect((yield* linkRepo(paths, join(dir, "app-feature")))?.root).toBe(main);
        expect(JSON.parse(readFileSync(paths.repos, "utf8"))).toEqual({ repos: [main] });
        expect(
          Object.keys(yield* assignSlots(paths, (yield* scanLinked(paths)).worktrees)),
        ).toHaveLength(3);
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
