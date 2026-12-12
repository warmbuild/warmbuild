import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer } from "effect";
import { FakeStore } from "../src/fake-transport.ts";
import { restoreArchive, saveArchive } from "../src/package-cache.ts";
import { defaultRemoteOptions, Remote } from "../src/remote.ts";
import { Stats } from "../src/stats.ts";

const PACKAGES = "dd/SourcePackages";
const CHECKOUT_FILE = "checkouts/alamofire/pack";
// Larger than one piece of the archive.
const CHECKOUT_BYTES = Buffer.alloc(5 * 1024 * 1024, 7);

// A checkout that commits a Package.resolved with these pins.
const checkout = (pins: string) => {
  const dir = mkdtempSync(join(tmpdir(), "warmbuild-checkout-"));
  execFileSync("git", ["init", "-q", dir]);
  writeFileSync(join(dir, "Package.resolved"), pins);
  execFileSync("git", ["-C", dir, "add", "Package.resolved"]);
  return dir;
};

// Every runner has its temporary directory at the same path; a test gives each "runner" a turn
// with one directory, emptied in between.
const runnerTemp = () => mkdtempSync(join(tmpdir(), "warmbuild-runner-"));

// What a build leaves: DerivedData with a build log and the packages Xcode resolved.
const build = (temp: string, derivedData = "dd") => {
  const packages = join(temp, derivedData, "SourcePackages");
  mkdirSync(join(temp, derivedData, "Logs/Build"), { recursive: true });
  mkdirSync(join(packages, "checkouts/alamofire"), { recursive: true });
  writeFileSync(join(packages, CHECKOUT_FILE), CHECKOUT_BYTES);
  writeFileSync(join(packages, "workspace-state.json"), "{}");
};

// When the job of a test started: a minute ago, so the packages its build writes are its own.
const JOB_STARTED = Date.now() - 60_000;
const HOUR_MS = 3_600_000;

// Dates a DerivedData's resolved packages, as a job that ran before (or a forged clock) left them.
const dateResolved = (temp: string, derivedData: string, at: number) => {
  const state = join(temp, derivedData, "SourcePackages/workspace-state.json");
  utimesSync(state, at / 1000, at / 1000);
};

const forget = (temp: string) => execFileSync("rm", ["-rf", join(temp, "dd")]);

const machine = (store: FakeStore, temp: string, canWrite: boolean, repository = "acme/app") => {
  const variables = {
    HOME: join(temp, "home"),
    RUNNER_TEMP: temp,
    GITHUB_REPOSITORY: repository,
    GITHUB_WORKFLOW: "CI",
    GITHUB_JOB: "build",
  };
  const base = Layer.mergeAll(Stats.layer, store.layer({ canWrite }));
  const remote = Remote.layer(defaultRemoteOptions).pipe(Layer.provideMerge(base));
  const environment = ConfigProvider.layer(ConfigProvider.fromEnvRecord(variables));
  return Layer.mergeAll(remote, NodeServices.layer, environment);
};

const on = (layer: ReturnType<typeof machine>, work: Effect.Effect<string, unknown, any>) =>
  Effect.runPromise(work.pipe(Effect.scoped, Effect.provide(layer)) as Effect.Effect<string>);

describe("the Swift package cache", () => {
  it("is saved by one runner and restored on a fresh one", async () => {
    const store = new FakeStore();
    const workspace = checkout("pins 1");
    const temp = runnerTemp();
    build(temp);
    expect(await on(machine(store, temp, true), saveArchive(workspace, JOB_STARTED))).toMatch(
      /saved \(/,
    );

    forget(temp);
    expect(await on(machine(store, temp, false), restoreArchive(workspace))).toMatch(/restored \(/);
    const restored = readFileSync(join(temp, PACKAGES, CHECKOUT_FILE));
    expect(restored.equals(CHECKOUT_BYTES)).toBe(true);
    expect(existsSync(join(temp, PACKAGES, "workspace-state.json"))).toBe(true);
  });

  it("is saved once per set of pins", async () => {
    const store = new FakeStore();
    const workspace = checkout("pins 1");
    const temp = runnerTemp();
    build(temp);
    const writer = machine(store, temp, true);
    await on(writer, saveArchive(workspace, JOB_STARTED));
    expect(await on(writer, saveArchive(workspace, JOB_STARTED))).toMatch(/saved already/);
    expect(await on(writer, saveArchive(checkout("pins 2"), JOB_STARTED))).toMatch(/saved \(/);
  });

  it("is not saved by a job that may not write", async () => {
    const store = new FakeStore();
    const workspace = checkout("pins 1");
    const temp = runnerTemp();
    build(temp);
    expect(await on(machine(store, temp, false), saveArchive(workspace, JOB_STARTED))).toMatch(
      /may not write/,
    );
    forget(temp);
    expect(await on(machine(store, temp, false), restoreArchive(workspace))).toMatch(
      /no Swift packages saved/,
    );
  });

  it("leaves packages the runner already has", async () => {
    const store = new FakeStore();
    const workspace = checkout("pins 1");
    const temp = runnerTemp();
    build(temp);
    await on(machine(store, temp, true), saveArchive(workspace, JOB_STARTED));
    expect(await on(machine(store, temp, false), restoreArchive(workspace))).toMatch(
      /has its Swift packages already/,
    );
  });

  it("is not restored for other pins or without a Package.resolved", async () => {
    const store = new FakeStore();
    const temp = runnerTemp();
    build(temp);
    await on(machine(store, temp, true), saveArchive(checkout("pins 1"), JOB_STARTED));
    forget(temp);
    const fresh = machine(store, temp, false);
    expect(await on(fresh, restoreArchive(checkout("pins 2")))).toMatch(/no Swift packages saved/);
    const bare = mkdtempSync(join(tmpdir(), "warmbuild-checkout-"));
    execFileSync("git", ["init", "-q", bare]);
    expect(await on(fresh, restoreArchive(bare))).toMatch(/no Package.resolved/);
    expect(existsSync(join(temp, PACKAGES))).toBe(false);
  });

  it("is not unpacked where the saved path is not this job's", async () => {
    const store = new FakeStore();
    const workspace = checkout("pins 1");
    const temp = runnerTemp();
    build(temp);
    await on(machine(store, temp, true), saveArchive(workspace, JOB_STARTED));
    forget(temp);
    const elsewhere = runnerTemp();
    expect(await on(machine(store, elsewhere, false), restoreArchive(workspace))).toMatch(
      /not this job's to fill/,
    );
    expect(existsSync(join(temp, PACKAGES))).toBe(false);
  });

  it("saves only packages this job resolved, not ones an earlier job left", async () => {
    const store = new FakeStore();
    const workspace = checkout("pins 1");
    const temp = runnerTemp();
    build(temp);
    dateResolved(temp, "dd", JOB_STARTED - HOUR_MS);
    const writer = machine(store, temp, true);
    expect(await on(writer, saveArchive(workspace, JOB_STARTED))).toMatch(/resolved no Swift/);
  });

  it("does not save packages dated in the future over the job's own", async () => {
    const store = new FakeStore();
    const workspace = checkout("pins 1");
    const temp = runnerTemp();
    build(temp);
    build(temp, "planted");
    dateResolved(temp, "planted", Date.now() + HOUR_MS);
    expect(await on(machine(store, temp, true), saveArchive(workspace, JOB_STARTED))).toMatch(
      /saved \(/,
    );
    forget(temp);
    execFileSync("rm", ["-rf", join(temp, "planted")]);
    await on(machine(store, temp, false), restoreArchive(workspace));
    expect(existsSync(join(temp, PACKAGES, "workspace-state.json"))).toBe(true);
    expect(existsSync(join(temp, "planted"))).toBe(false);
  });
});
