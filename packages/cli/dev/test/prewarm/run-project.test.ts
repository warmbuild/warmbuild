import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { Console, Effect } from "effect";
import { addProject } from "../../src/prewarm/add.ts";
import { holdingLock } from "../../src/prewarm/lock.ts";
import { type PrewarmProject, readPrewarmProjects } from "../../src/prewarm/registry.ts";
import { readPrewarmResults } from "../../src/prewarm/results.ts";
import { type PrewarmOptions, prewarmProject } from "../../src/prewarm/run-project.ts";
import { prewarmStatus } from "../../src/prewarm/status.ts";
import { capture, devHome } from "../dev-home.ts";
import { git, temp } from "../linked/repo-fixtures.ts";

const clonedCheckout = () => {
  const dir = temp();
  const origin = join(dir, "origin.git");
  const author = join(dir, "author");
  git(dir, "init", "--bare", origin);
  git(dir, "clone", origin, author);
  git(author, "commit", "--allow-empty", "-m", "one");
  git(author, "push", "origin", "HEAD:main");
  git(dir, "clone", origin, join(dir, "app"));
  return { checkout: join(dir, "app"), author };
};

const pushCommit = (author: string) => {
  git(author, "commit", "--allow-empty", "-m", "next");
  git(author, "push", "origin", "HEAD:main");
};

const projectOf = (checkout: string, script: string): PrewarmProject => ({
  checkout,
  ref: "origin/main",
  command: ["sh", "-c", script],
  path: process.env.PATH ?? "",
  addedAt: 0,
});

const manual: PrewarmOptions = { trigger: "manual", force: false };

describe("prewarm run", () => {
  it("runs the command when the ref moved, logs it, and skips it while it has not", () =>
    Effect.gen(function* () {
      const home = devHome();
      const { checkout, author } = clonedCheckout();
      const project = projectOf(checkout, 'echo "built $WARMBUILD_PREWARM_SHA"; echo oops >&2');
      const run = (options = manual) =>
        prewarmProject(home.paths, project, options).pipe(Effect.provide(home.layer));

      const first = yield* run();
      expect(first.kind).toBe("ran");
      if (first.kind !== "ran") return;
      expect(first.run.outcome).toBe("succeeded");
      const log = readFileSync(first.run.log, "utf8");
      expect(log).toContain(`built ${first.run.sha}`);
      expect(log).toContain("oops");
      expect(log).toContain("$ sh -c");

      expect((yield* run()).kind).toBe("up-to-date");
      expect((yield* run({ ...manual, force: true })).kind).toBe("ran");

      pushCommit(author);
      const moved = yield* run();
      expect(moved.kind === "ran" && moved.run.sha !== first.run.sha).toBe(true);
      const results = yield* readPrewarmResults(home.paths).pipe(Effect.provide(home.layer));
      expect(results.projects[checkout]?.lastSuccess?.sha).toBe(
        moved.kind === "ran" ? moved.run.sha : undefined,
      );
    }));

  it("records a failing command and keeps the last success", () =>
    Effect.gen(function* () {
      const home = devHome();
      const { checkout, author } = clonedCheckout();
      const good = yield* prewarmProject(home.paths, projectOf(checkout, "true"), manual).pipe(
        Effect.provide(home.layer),
      );
      pushCommit(author);
      const bad = yield* prewarmProject(home.paths, projectOf(checkout, "exit 3"), manual).pipe(
        Effect.provide(home.layer),
      );
      expect(bad.kind === "ran" && bad.run.outcome).toBe("failed");
      expect(bad.kind === "ran" && bad.run.exitCode).toBe(3);
      const results = yield* readPrewarmResults(home.paths).pipe(Effect.provide(home.layer));
      const kept = results.projects[checkout]?.lastSuccess?.sha;
      expect(kept).toBe(good.kind === "ran" ? good.run.sha : undefined);
    }));

  it("fails without running when the ref does not resolve", () =>
    Effect.gen(function* () {
      const home = devHome();
      const { checkout } = clonedCheckout();
      const marker = join(temp(), "ran");
      const project = { ...projectOf(checkout, `touch ${marker}`), ref: "origin/nope" };
      const outcome = yield* prewarmProject(home.paths, project, manual).pipe(
        Effect.provide(home.layer),
      );
      expect(outcome.kind === "ran" && outcome.run.outcome).toBe("failed");
      expect(outcome.kind === "ran" && outcome.run.message).toMatch(/origin\/nope/);
      expect(existsSync(marker)).toBe(false);
    }));

  it("refuses to run beside another prewarm", () =>
    Effect.gen(function* () {
      const home = devHome();
      const { checkout } = clonedCheckout();
      const project = projectOf(checkout, "true");
      const inner = prewarmProject(home.paths, project, manual);
      const running = { pid: process.pid, checkout: "/elsewhere", startedAt: 0 };
      const error = yield* holdingLock(home.paths, running, inner).pipe(
        Effect.flip,
        Effect.provide(home.layer),
      );
      expect(error._tag).toBe("PrewarmBusy");
    }));
});

describe("prewarm add", () => {
  it("registers the checkout with the remote's default branch and the shell's PATH", () =>
    Effect.gen(function* () {
      const home = devHome();
      const output = capture();
      const { checkout } = clonedCheckout();
      const request = { dir: checkout, ref: undefined, command: ["make", "warm"] };
      yield* addProject(home.paths, request).pipe(
        Effect.provideService(Console.Console, output.console),
        Effect.provide(home.layer),
      );
      const projects = yield* readPrewarmProjects(home.paths).pipe(Effect.provide(home.layer));
      expect(projects).toHaveLength(1);
      expect(projects[0]).toMatchObject({
        checkout,
        ref: "origin/main",
        command: ["make", "warm"],
      });
      expect(output.out[0]).toContain("daily 05:00-09:00");

      writeFileSync(home.paths.config, JSON.stringify({ prewarmWindow: "04:00-06:00" }));
      const status = yield* prewarmStatus(home.paths).pipe(Effect.provide(home.layer));
      expect(status?.window).toBe("04:00-06:00");
      expect(status?.projects[0]?.lastRun).toBeNull();
    }));

  it("rejects a ref that is not a commit", () =>
    Effect.gen(function* () {
      const home = devHome();
      const { checkout } = clonedCheckout();
      const request = { dir: checkout, ref: "origin/nope", command: ["true"] };
      const error = yield* addProject(home.paths, request).pipe(
        Effect.flip,
        Effect.provide(home.layer),
      );
      expect(error.message).toMatch(/origin\/nope is not a commit/);
    }));
});
