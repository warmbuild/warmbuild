import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { ConfigProvider, Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import type { CiFill } from "../../src/ci-fill/ci-fill.ts";

export const temp = () => realpathSync(mkdtempSync(join(tmpdir(), "wb-doctor-")));

export const git = (cwd: string, ...args: Array<string>) =>
  execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...args],
    { cwd, encoding: "utf8" },
  ).trim();

export const app = (files: Record<string, string> = { "project.yml": "name: App\n" }) => {
  const dir = join(temp(), "app");
  mkdirSync(dir);
  git(dir, "init", "-q");
  for (const [rel, text] of Object.entries(files)) writeFileSync(join(dir, rel), text);
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "one");
  return dir;
};

// No XCODE_XCCONFIG_FILE unless a test sets it, whatever the shell running the tests has, and
// never this Mac's own sign-in.
const environment = (variables: Record<string, string>) =>
  ConfigProvider.layer(
    ConfigProvider.fromEnvRecord({
      HOME: process.env.HOME ?? "",
      WARMBUILD_CREDENTIALS: join(temp(), "credentials.json"),
      ...variables,
    }),
  );

export const services = Layer.mergeAll(FetchHttpClient.layer, environment({})).pipe(
  Layer.provideMerge(NodeServices.layer),
);

export const withXcconfig = (xcconfig: string) =>
  Effect.provide(environment({ XCODE_XCCONFIG_FILE: xcconfig }));

export const byId = (checks: ReadonlyArray<{ id: string }>, id: string) =>
  checks.find((c) => c.id === id) as
    | { id: string; ok: boolean; detail: string; fix?: string; skipped?: boolean }
    | undefined;

export const XCODE_26_1 = "Xcode 26.1 Build version 17B55";

export const CI_FILL: CiFill = {
  id: 7,
  sha: "0123abcd4567",
  ref: "refs/heads/main",
  createdAt: 1_700_000_000_000,
  xcode: XCODE_26_1,
  hits: 90,
  misses: 10,
};
