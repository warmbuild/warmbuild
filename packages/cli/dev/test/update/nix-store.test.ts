import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { ConfigProvider, Console, Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { devPaths } from "../../src/dev.ts";
import { devUpdate } from "../../src/update/dev-update.ts";
import { install } from "../../src/program-install.ts";
import { update } from "../../src/update/update.ts";
import { capture } from "../dev-home.ts";
import { temp } from "../doctor/fixtures.ts";

const STORE_PATH = "0123456789abcdfghijklmnpqrsvwxyz-warmbuild-1.14.2";

const nixStore = () => {
  const store = temp();
  const program = join(store, STORE_PATH, "bin", "warmbuild");
  mkdirSync(join(store, STORE_PATH, "bin"), { recursive: true });
  writeFileSync(program, "the binary from the flake", { mode: 0o555 });
  return { store, program };
};

const noNetwork = (async () => {
  throw new Error("a Nix install must not ask for releases");
}) as typeof fetch;

const withStore = (store: string, environment: Record<string, string> = {}) =>
  Effect.provide(
    Layer.mergeAll(
      NodeServices.layer,
      FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, noNetwork))),
      ConfigProvider.layer(ConfigProvider.fromEnvRecord({ NIX_STORE_DIR: store, ...environment })),
    ),
  );

describe("a warmbuild from the Nix store", () => {
  it.effect("start points the command at the store path instead of copying it", () => {
    const { store, program } = nixStore();
    const home = temp();
    const paths = devPaths(home, "binary");
    return Effect.gen(function* () {
      mkdirSync(paths.bin, { recursive: true });
      writeFileSync(paths.bundle, "// a bundle from an earlier npm install");
      const installed = yield* install(paths, program);
      expect(installed.launcher).toEqual([paths.command]);
      expect(readFileSync(paths.command, "utf8")).toBe(`#!/bin/sh\nexec "${program}" "$@"\n`);
      expect(statSync(paths.command).mode & 0o777).toBe(0o755);
      expect(existsSync(paths.bundle)).toBe(false);
      expect(readFileSync(program, "utf8")).toBe("the binary from the flake");
    }).pipe(withStore(store));
  });

  it.effect("a newer flake's start repoints the command", () => {
    const { store, program } = nixStore();
    const newer = join(store, "zyxwvsrqpnmlkjihgfdcba9876543210-warmbuild-1.15.0", "bin");
    mkdirSync(newer, { recursive: true });
    writeFileSync(join(newer, "warmbuild"), "the newer binary");
    const paths = devPaths(temp(), "binary");
    return Effect.gen(function* () {
      yield* install(paths, program);
      yield* install(paths, join(newer, "warmbuild"));
      expect(readFileSync(paths.command, "utf8")).toContain(join(newer, "warmbuild"));
    }).pipe(withStore(store));
  });

  it.effect("outside the store, start still copies the binary", () => {
    const { store } = nixStore();
    const home = temp();
    const paths = devPaths(home, "binary");
    const downloaded = join(home, "downloaded-warmbuild");
    writeFileSync(downloaded, "binary from install.sh");
    return Effect.gen(function* () {
      yield* install(paths, downloaded);
      expect(readFileSync(paths.command, "utf8")).toBe("binary from install.sh");
    }).pipe(withStore(store));
  });

  it.effect("update leaves the version to Nix and asks no release", () => {
    const { store, program } = nixStore();
    const paths = devPaths(temp(), "binary");
    return Effect.gen(function* () {
      const result = yield* update(paths, { current: "1.14.2", program });
      expect(result).toEqual({ kind: "nix", version: "1.14.2", program });
      expect(existsSync(paths.program)).toBe(false);
      expect(existsSync(join(paths.home, "update.json"))).toBe(false);
    }).pipe(withStore(store));
  });

  it.effect("warmbuild update says the version comes from Nix", () => {
    const { store, program } = nixStore();
    const home = temp();
    const output = capture();
    return Effect.gen(function* () {
      yield* devUpdate({ program });
      expect(output.out.join("\n")).toContain("comes from Nix");
      expect(output.out.join("\n")).toContain("nix flake update warmbuild");
    }).pipe(
      Effect.provideService(Console.Console, output.console),
      withStore(store, { WARMBUILD_HOME: home }),
    );
  });
});
